/**
 * ============================================================================
 * 👁 Аналитик проверяет Наблюдателя (решение владельца 13.12)
 * ============================================================================
 * Наблюдатель — программа: читает рабочую группу WhatsApp и записывает каждое сообщение — вид операции,
 * госномер (при замене — «откуда / куда»), даты «с / по», суммы, пробег, топливо. Люди пишут как хотят —
 * программа может ошибиться или не понять. С 24.12 каждое новое сообщение ИИ читает сразу (groupReader.js:
 * через 15 секунд, вместе с бронями машины и прошлыми сообщениями автора). 4 раза в день (11:00, 14:00, 17:00,
 * 20:00 по Пхукету) — подстраховка: Аналитик проходит по ВСЕМ сообщениям за 60 дней, которые ещё не проверял:
 *  - без ИИ: сообщения портала [portal …] — не трогает; «ok / да / спасибо» — переписка; ответы на вопросы
 *    бота — их разбирает analystQuestions.js; всё это тоже считается проверенным;
 *  - распознанные: ИИ сверяет запись с текстом — вид, госномер, даты, суммы (залог, доставка, аренда),
 *    пробег и топливо. Ошибка, ИИ уверен не ниже порога (90 %) и новая запись сходится со здравым смыслом
 *    (senseOf) — исправляет сам («Почему так», «Отменить»); в сообщении старше 2 дней — только даты и пробег.
 *    Новая запись доказана самим текстом («Delivery: 900 thb», «To: … 6907» — reportProof.js) — тоже сам, и в старом
 *    сообщении, и когда ИИ сомневается (правило obs_text); если от этого не меняются доходы и расходы в «Финансах».
 *    Иначе — вопрос автору отчёта в группе с готовыми вариантами (решение 24.12: владельцу такие не идут).
 *    С 25.12 (#514): у возврата и забора залог — «Returned / To return», доставка — «Pick up»; спрашивает только
 *    о том, чего в отчёте нет или что в нём не сходится. Отчёт верен сам по себе — догадка ИИ его не меняет;
 *  - непонятые (Наблюдатель «не понял» или счёл перепиской, а это работа): ИИ разбирает и вносит в портал
 *    (analystActs.js) — запись операции, ремонт до даты, конец ремонта, сервисная книжка, поломка у клиента
 *    (задача менеджеру, потом заявка механику), доставка (задача курьеру). Деньги — никогда сам: готовая
 *    операция в «Ждут вас → 💰 Финансы» с кнопкой «Внести». Старше 2 дней — только запись и сервисная книжка;
 *  - не хватает данных (нет госномера и т. п.) — вопрос автору ответом на его сообщение (analystQuestions.js,
 *    до 4 уточнений, потом задача админу).
 * Запись, которую исправил человек, не трогает. Открытых вопросов по старым сообщениям — не больше 10
 * сразу: остальное подождёт ответов. Каждое проверенное сообщение — в analyst_obs_checks:
 * из этого точность Наблюдателя (карточка Наблюдателя в «Персонале», Кадровик, недельный отчёт).
 * ============================================================================
 */
import crypto from 'node:crypto';
import * as db from './db.js';
import { nowIso, DAY_MS } from './util.js';
import { HttpError } from './http.js';
import { aiAllowed } from './itSettings.js';
import { OPERATION_KINDS, setRecord, setRepeat, unsetRepeat } from './journal/journal.js';
import { depositOnlyPlates } from './journal/parse.js';
import { invalidateFleet } from './fleet.js';
import { invalidateStatuses } from './vehicleStatus.js';
import { fromMessage, cashExists } from './analystActs.js';
import { canonKey } from './plateAlias.js';
import { twinKey, twinTail } from './plateTwins.js';
import { listVehicles, keyOf } from './fleetStore.js';
import { contextOf, previousOf, senseOf, selfDoubt, maskPhones, textOf } from './groupReader.js';
import { provenByText, moneyInText, dateInText, dateStands, endByDays, isBack } from './reportProof.js';
import { MONEY, moneyKeys, moneyRow, moneyOf, recordOf } from './reportRecord.js';
import { impossibleProposal } from './analystDateTypos.js';
import { noteEvent, dropEvent } from './newEvents.js';
import { SAME_RENT_RULES, secondIssue } from './analystSameRent.js';
export { recordOf };

/** obs_fix — по прочтению ИИ; obs_text — новая запись доказана текстом отчёта (своя точность) */
export const OBS_RULES = { obs_fix: 90, obs_text: 97, ...SAME_RENT_RULES };
/** Часы проверки по Пхукету */
export const OBS_SLOTS = [11, 14, 17, 20];
const BKK_MS = 7 * 3600000;
/** Сколько дней группы смотрит Аналитик (решение владельца 13.12: 60 — чтобы найти нужное) */
export const WINDOW_DAYS = 60;
const WINDOW_MS = WINDOW_DAYS * DAY_MS;
/** Старше — сам не правит и не делает действий (кроме сервисной книжки), только спрашивает */
const SELF_FIX_MS = 2 * DAY_MS;
const BATCH = 20;
const MAX_RUN = 100;
/** Что исправляет сам в сообщении старше 2 дней */
const OLD_SELF = new Set(['dFrom', 'dTo', 'km', 'fuel']);
/** Открытых вопросов по старым сообщениям — не больше стольких сразу */
const OLD_ASK_CAP = 10;
const OK_AFTER_MS = 7 * DAY_MS;
const ANALYST = 'ai:analyst';
/** Ниже этой точности (из 10 и больше проверенных за неделю) — Кадровик ставит задачу админу */
export const OBS_LOW_PCT = 90;
const AI_KINDS = [...OPERATION_KINDS, 'note'];
// «Другое событие»: такого вида отчёта у портала нет — не подгоняем под ближайший (newEvents.js)
const OTHER = 'other';
const SWAP = new Set(['changed', 'change_task']);
const ACTIONS = ['none', 'repair_until', 'repair_done', 'service', 'breakdown', 'delivery', 'money', 'ask'];
const WORKS = ['oil', 'oil_filter', 'air_filter', 'brakes', 'tires', 'other'];
// Действия — для сообщений, которые Наблюдатель не понял, счёл перепиской или записал как «сервис»
const ACT_KINDS = new Set(['note', 'service']);
// Та же сумма в другой строке возврата: «Received: 500 thb (pick up)», «1 day extra: 1,800»
const SAME_SUM = { deposit: /depos|return|refund/i, delivery: /pick|deliv/i };

// Сообщения группы, которые Аналитик ещё не проверял (исправленные человеком — не трогаем)
const UNCHECKED = `SELECT m.id, m.ts, m.author, m.author_name, m.text, m.kind, m.status, m.data, m.edited_by, m.quoted_id, m.wa_edit_at,
      qm.text AS quoted_text FROM wa_messages m LEFT JOIN wa_messages qm ON qm.id = m.quoted_id
    WHERE m.source = 'live' AND m.repeat_of IS NULL AND m.kind NOT IN ('media', 'question', 'shift_start', 'shift_end')
      AND instr(COALESCE(m.text, ''), '[portal ') = 0
      AND (m.edited_by IS NULL OR m.edited_by = 'ai:analyst') AND m.id NOT IN (SELECT message_id FROM analyst_obs_checks)`;
let Q = null;
const q = () => Q || (Q = {
  // Сообщения за 60 дней, которые ещё не проверяли (сначала новые): без сообщений портала, фото без подписи,
  // отметок смены, повторов и исправленного людьми. quoted_text — на что ответили (ответ на вопрос бота)
  msgs: db.raw.prepare(`${UNCHECKED} AND m.ts > ? AND m.ts <= ? ORDER BY m.ts DESC LIMIT ?`),
  one: db.raw.prepare(`${UNCHECKED} AND m.id = ?`),
  msg: db.raw.prepare('SELECT id, ts, author, author_name, text, kind, status, data, edited_by, edited_at, wa_edit_at, quoted_id, repeat_of FROM wa_messages WHERE id = ?'),
  // Как автор считает дни: его отчёты, где есть и обе даты, и число дней
  habit: db.raw.prepare(`SELECT json_extract(data, '$.fields.from') f, json_extract(data, '$.fields.to') t, json_extract(data, '$.fields.days') n
    FROM wa_messages WHERE author = ? AND id != ? AND source = 'live' AND repeat_of IS NULL AND kind IN ('booking', 'issue', 'extension')
      AND json_extract(data, '$.fields.days') > 0 AND json_extract(data, '$.fields.to') IS NOT NULL ORDER BY ts DESC LIMIT 40`),
  hypByKey: db.raw.prepare("SELECT id FROM analyst_hypotheses WHERE key = ? AND state = 'open'"),
  // Открытые вопросы об этой записи (сообщение с тех пор исправили или автор дописал ответ)
  openObs: db.raw.prepare("SELECT id, data FROM analyst_hypotheses WHERE state = 'open' AND kind = 'obs' AND target = ? AND rule IN ('obs_fix', 'obs_text')"),
  // Госномер в этом отчёте Аналитик уже исправил (analystPlates.js, analystVehicle.js)
  plateFix: db.raw.prepare("SELECT data FROM analyst_actions WHERE target = ? AND kind = 'obs' AND state = ? AND json_extract(data, '$.typo.now') IS NOT NULL ORDER BY id DESC LIMIT 1"),
  hypGone: db.raw.prepare("UPDATE analyst_hypotheses SET state = 'gone', decided_at = ? WHERE id = ? AND state = 'open'"),
  addCheck: db.raw.prepare('INSERT OR IGNORE INTO analyst_obs_checks (message_id, at, ts, verdict, rec_status, conf) VALUES (?, ?, ?, ?, ?, ?)'),
  setCheck: db.raw.prepare('UPDATE analyst_obs_checks SET verdict = ? WHERE message_id = ?'),
  dropCheck: db.raw.prepare('DELETE FROM analyst_obs_checks WHERE message_id = ?'),
  // Даты отчёта исправили — в связи с заявкой они те же
  linkDates: db.raw.prepare('UPDATE request_links SET date_from = ?, date_to = ? WHERE ref = ?'),
  // Что за неделю прочитали неверно или не поняли — список для «🧠 Обучения»
  badWeek: db.raw.prepare(`SELECT c.message_id, c.ts, c.verdict, c.rec_status, m.kind FROM analyst_obs_checks c LEFT JOIN wa_messages m ON m.id = c.message_id
    WHERE c.ts > ? AND c.ts <= ? AND c.verdict IN ('fixed', 'wrong', 'parsed', 'author', 'asked') ORDER BY c.ts DESC LIMIT 300`),
  stats: db.raw.prepare('SELECT verdict, rec_status, COUNT(*) n FROM analyst_obs_checks WHERE ts > ? AND ts <= ? GROUP BY verdict, rec_status'),
  // Открытые вопросы владельцу по старым сообщениям (старше 2 дней)
  oldOpen: db.raw.prepare(`SELECT COUNT(*) n FROM analyst_hypotheses WHERE state = 'open' AND kind IN ('obs', 'act', 'cash')
    AND target LIKE 'msg:%' AND json_extract(data, '$.ts') < ?`)
});

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const iso = (ms) => new Date(ms).toISOString();
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
// Госномер из текста; сменённый номер (plateAlias.js) — нынешний номер той же машины
const digits = (v) => { const d = (String(v || '').match(/\d{2,5}/) || [''])[0]; return d ? canonKey(d) : d; };
const isoDay = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
const num = (v) => { const n = Number(String(v ?? '').replace(/[\s,]/g, '')); return Number.isFinite(n) && n > 0 ? n : null; };

/**
 * Ключ исправления записи. Сообщение исправили в WhatsApp или автор ответил — это уже другой текст: ключ новый,
 * иначе прочитанное заново не применилось бы («такое уже было»)
 */
export function keyOfMsg(row) {
  const add = parse(row.data, {}).analystAdd || '';
  if (!row.wa_edit_at && !add) return `obs:${row.id}`;
  return `obs:${row.id}:${crypto.createHash('sha1').update(`${row.text}\n${add}`).digest('hex').slice(0, 8)}`;
}

/* ------------------------------------------------------------ Что проверять */

// Обычная переписка без госномера и без слов отчёта — не отчёт: ИИ её не показываем, считаем «переписка»
const REPORT_WORDS = /\b(rent(ed)?|book(ing|ed)?|return(ed)?|accept(ed)?|deliver(y|ed)?|pick ?up|change[ds]?|extension|extend(ed)?|payment|paid|pay|deposit|service|repair|swap|broken?|fix(ed)?|oil|filter|brakes?|tires?|tyres?|flat|accident|not working|does ?n'?t work|ready|garage|fuel|petrol|wash|cash|transfer|refund)\b/i;
// По-русски \b не работает (кириллица — не «буква» для \b): корни слов без границ
const REPORT_WORDS_RU = /(ремонт|сломал|сломан|не работает|прокол|авари|масл|фильтр|тормоз|колес|готов|доставк|отвез|забрал|выдал|вернул|продлил|залог|оплат|заплатил|бензин|мойк|помыл|налич|перевод|возврат)/i;
// Сумма, пробег или номер (3 цифры и больше) — тоже повод проверить
export const worthChecking = (row) => row.kind !== 'note'
  || (String(row.text || '').trim().length >= 12 && (/#\s?\d{2,5}\b|\d{3,}/.test(row.text) || REPORT_WORDS.test(row.text) || REPORT_WORDS_RU.test(row.text)));
/** Ответ на вопрос бота (на сообщение с меткой портала) — его разбирает analystQuestions.js */
const isBotAnswer = (row) => String(row.quoted_text || '').includes('[portal ');

const PART_KINDS = new Set(['booking', 'issue']);
const partSig = (list) => (list || []).map((p) => [p.plate || null, p.from, p.to]);
/**
 * Части аренды, как их прочитал ИИ, — только если всё это есть в тексте: номера, даты, дни идут подряд и машины
 * меняются. Иначе null: придуманную или рваную аренду не записываем
 */
export function partsFromAi(list, text) {
  if (!Array.isArray(list) || list.length < 2 || list.length > 8) return null;
  const out = list.map((p) => ({ plate: digits(p.plate) || null, model: clip(p.model, 40) || null, from: isoDay(p.from), to: isoDay(p.to) }));
  const nextDay = (d) => iso(Date.parse(`${d}T00:00:00Z`) + DAY_MS).slice(0, 10);
  for (const [i, p] of out.entries()) {
    if (!p.from || !p.to || p.to < p.from || !dateInText(p.from, text) || !dateInText(p.to, text)) return null;
    if (p.plate ? !numberInText(p.plate, text) : !p.model) return null;
    const prev = out[i - 1];
    if (prev && (p.from < prev.to || p.from > nextDay(prev.to) || (p.plate === prev.plate && (p.plate || p.model === prev.model)))) return null;
  }
  return out[0].plate ? out : null;
}

/**
 * Как автор считает дни аренды: 0 — сутками (25.12, 2 дня → 27.12), -1 — вместе с первым днём (→ 26.12);
 * null — отчётов мало или пишет по-разному
 */
function dayHabit(row) {
  if (!row.author) return null;
  const list = q().habit.all(row.author, row.id).filter((x) => isoDay(x.f) && isoDay(x.t))
    .map((x) => Math.round((Date.parse(x.t) - Date.parse(x.f)) / DAY_MS) - Number(x.n)).filter((x) => Math.abs(x) <= 1);
  if (list.length < 4) return null;
  return [0, -1].find((k) => list.filter((x) => x === k).length >= list.length * 0.9) ?? null;
}

/** Что ещё известно об отчёте, кроме записи: строки денег, число дней и как их считает автор, день отчёта */
function reportFacts(row) {
  const f = parse(row.data, {}).fields || {};
  const days = (f.blocks || []).length ? null : Number(f.days) || null;
  return { money: f.money || [], days, habit: days ? dayHabit(row) : null, day: new Date(Date.parse(row.ts) + BKK_MS).toISOString().slice(0, 10),
    orders: (f.blocks || []).filter((b) => b.own) };
}

/**
 * Отчёт на две машины («1. Veloz … 2. Staria …»): запись — о первой, у второй свои даты и сумма (блок own). ИИ часто
 * называет даты, номер или сумму второй — это не ошибка записи (решение 27.12)
 */
function withoutOrders(a, { orders = [], money = [] }) {
  if (!orders.length) return a;
  const out = { ...a, parts: [] };
  const plates = orders.map((b) => digits(b.plate)).filter(Boolean);
  const from = isoDay(a.from);
  const to = isoDay(a.to);
  if (orders.some((b) => (from && b.from === from) || (to && b.to === to))) Object.assign(out, { from: '', to: '' });
  if (plates.includes(digits(a.plate))) out.plate = '';
  for (const [k, keys] of MONEY) {
    const n = num(a[k]);
    if (n && money.some((m) => (m.plate || m.order || m.common) && (keys.includes(m.key) || m.key === 'total') && (m.amounts || []).some((x) => x.amount === n))) out[k] = '';
  }
  return out;
}
// Подпись записи: вид, машины, даты (как раньше — открытые вопросы со старой подписью остаются в силе) …
export const sigOf = (r) => JSON.stringify([r.kind, [...(r.main || [])].sort(), r.from || null, r.to || null, r.dFrom || null, r.dTo || null,
  ...(r.parts ? [partSig(r.parts)] : [])]);
// … и суммы, пробег, топливо
export const sig2Of = (r) => JSON.stringify([...MONEY.map(([k]) => (r[k] ? `${r[k].amount} ${r[k].currency}` : null)), r.km || null, r.fuel ?? null]);

/** Число есть в тексте (с разделителями тысяч: «61 000», «5,000»)? — ИИ не выдумывает суммы */
export function numberInText(n, text) {
  const norm = String(text || '').replace(/(\d)[\s,.](?=\d{3}(?!\d))/g, '$1');
  const has = (x) => new RegExp(`(^|[^\\d])${Number(x)}([^\\d]|$)`).test(norm);
  // Вторую машину с теми же цифрами люди пишут без букв: 21455 — это «#1455»
  return has(n) || (Number(n) > 9999 && Boolean(twinTail(n)) && has(twinTail(n)));
}

/**
 * Версия ИИ поверх записи: что отличается (вид, госномер, «откуда / куда», даты, суммы, пробег, топливо).
 * Сумму или пробег меняет, только если её нет в записи или записанного числа нет в тексте, а число ИИ в тексте есть.
 * Дату — только если записанная не верна сама по себе (dateStands) или другая дата есть в тексте.
 * facts (reportFacts) — строки денег отчёта, число дней, день отчёта
 */
export function aiFix(rec, said, text = '', facts = {}) {
  const twin = (plate, model) => twinKey(plate, model, text);
  const a = withoutOrders({ ...said, plate: twin(said.plate, said.model), plateFrom: twin(said.plateFrom), plateTo: twin(said.plateTo),
    ...(Array.isArray(said.parts) ? { parts: said.parts.map((p) => ({ ...p, plate: twin(p.plate, p.model) })) } : {}) }, facts);
  const kind = AI_KINDS.includes(a.kind) ? a.kind : rec.kind;
  const fix = { ...rec, main: [...rec.main], kind };
  const diff = [];
  if (kind !== rec.kind) diff.push('kind');
  // Аренда с пересадками: машины и даты сравниваем частями, а не «первая машина и весь срок»
  const parts = PART_KINDS.has(kind) ? partsFromAi(a.parts, text) : null;
  const byParts = PART_KINDS.has(kind) && Boolean(parts || rec.parts);
  if (parts && JSON.stringify(partSig(parts)) !== JSON.stringify(partSig(rec.parts))) {
    Object.assign(fix, { parts, main: [...new Set(parts.map((p) => p.plate).filter(Boolean))], from: null, to: null, dFrom: parts[0].from, dTo: parts[0].to });
    diff.push('parts');
  }
  if (byParts) { /* уже сравнили */ } else if (SWAP.has(kind)) {
    const pf = digits(a.plateFrom);
    const pt = digits(a.plateTo);
    if (pf && pf !== rec.from) { fix.from = pf; diff.push('plateFrom'); }
    if (pt && pt !== rec.to) { fix.to = pt; diff.push('plateTo'); }
    if ((pf || pt) && fix.main.length) { fix.main = []; if (!diff.includes('plateFrom') && !diff.includes('plateTo')) diff.push('plate'); }
  } else {
    const p = digits(a.plate);
    // Список номеров («#1124 + #284 #7032 + 7376») код прочитал целиком: один номер от ИИ его не заменяет (решение 02.01)
    const list = rec.main.length > 1 && rec.main.every((x) => numberInText(Number(x), text));
    if (p && !rec.main.includes(p) && !list) { fix.main = [p]; diff.push('plate'); }
    // Была замена, стала другая операция: машина — та, что назвал ИИ (или «куда»)
    if (SWAP.has(rec.kind)) {
      if (!fix.main.length && (rec.to || rec.from)) fix.main = [rec.to || rec.from];
      fix.from = null;
      fix.to = null;
    }
  }
  // Возврат и забор закрывают аренду днём отчёта: дата в них («Date: 04.12») ничего в портале не меняет
  const back = isBack(kind);
  for (const [k, v] of back || byParts ? [] : [['dFrom', a.from], ['dTo', a.to]]) {
    let d = isoDay(v);
    // «Day: 2» без даты возврата: считаем дни так, как их считает автор
    const byDays = k === 'dTo' && !rec.dTo ? endByDays(fix.dFrom, facts, text) : null;
    if (byDays && (!d || Math.abs(Date.parse(d) - Date.parse(byDays)) <= DAY_MS)) d = byDays;
    if (!d || d === rec[k]) continue;
    if (rec[k] && !dateInText(d, text) && dateStands(k, rec, facts, text)) continue;
    fix[k] = d;
    diff.push(k);
  }
  const trusted = (old) => old !== null && old !== undefined && numberInText(old, text);
  for (const [k, keys] of moneyKeys(kind)) {
    const n = num(a[k]);
    // Вид стал другим («Accepted» прочитали как переписку) — сумма, может, уже записана в строке нового вида
    const was = kind === rec.kind ? rec[k] : moneyOf({ money: facts.money }, keys, back) || rec[k];
    fix[k] = was;
    if (!n || (was && (was.amount === n || trusted(was.amount)))) continue;
    if (back && (facts.money || []).some((x) => (k === 'rent' || (x.key !== 'other' && SAME_SUM[k].test(x.text || ''))) && (x.amounts || []).some((v) => v.amount === n))) continue;
    // Валюта — как в тексте («500 usdt»); доставка с опечаткой («1,00 thb») следует из итога отчёта
    const said = moneyInText(k, n, text, kind);
    if (!said && !numberInText(n, text)) continue;
    const cur = said?.currency || (k === 'deposit' && /^[A-Z]{3}$/.test(String(a.depositCur || '')) ? a.depositCur : was?.currency || 'THB');
    fix[k] = { amount: n, currency: cur };
    diff.push(k);
  }
  const km = num(a.km);
  if (km && km >= 10 && numberInText(km, text) && km !== rec.km && !trusted(rec.km)) { fix.km = km; diff.push('km'); }
  const fuel = num(a.fuel);
  if (fuel && fuel <= 100 && numberInText(fuel, text) && fuel !== rec.fuel && !trusted(rec.fuel)) { fix.fuel = fuel; diff.push('fuel'); }
  return { fix, diff };
}

/** Как исправлен госномер отчёта: { was, now, … } или null. state: 'applied' — исправил сам, 'undone' — человек отменил */
export const plateFixOf = (messageId, state = 'applied') => parse(q().plateFix.get(`msg:${messageId}`, state)?.data, {}).typo || null;

/** ИИ читает по тексту и вернул бы номер с ошибкой («#7232» вместо #7323): номер, который уже исправлен, не трогаем */
function keepPlate(row, rec, { fix, diff }) {
  const typo = diff.some((k) => ['plate', 'plateFrom', 'plateTo'].includes(k)) ? plateFixOf(row.id) : null;
  if (!typo?.was) return { fix, diff };
  const [was, now] = [typo.was, typo.now].map((p) => canonKey(String(p)));
  const back = { plate: rec.main.includes(now) && fix.main.includes(was), plateFrom: rec.from === now && fix.from === was, plateTo: rec.to === now && fix.to === was };
  const kept = { ...fix, ...(back.plate ? { main: [...rec.main] } : {}), ...(back.plateFrom ? { from: rec.from } : {}), ...(back.plateTo ? { to: rec.to } : {}) };
  return { fix: kept, diff: diff.filter((k) => !back[k]) };
}

/** Машина из строки «залог перенесли на BYD #9321» — не машина отчёта, что бы ни прочитал ИИ (решение 29.12) */
export function keepDeposit(row, rec, { fix, diff }) {
  const moved = depositOnlyPlates(row.text);
  const own = (list) => list.filter((p) => !moved.has(p));
  const main = own(fix.main).length ? own(fix.main) : own(rec.main);
  if (!moved.size || !main.length) return { fix, diff };
  const drop = new Set();
  if (JSON.stringify([...main].sort()) === JSON.stringify([...rec.main].sort())) drop.add('plate');
  const parts = (fix.parts || []).some((p) => moved.has(p.plate)) ? rec.parts : fix.parts;
  if (parts !== fix.parts) drop.add('parts');
  return { fix: { ...fix, main, parts }, diff: diff.filter((k) => !drop.has(k)) };
}

/**
 * Бронь и «Rented» той же аренды уже есть: ни ИИ, ни ответ на вопрос не сделают из брони вторую выдачу
 * (двойная выручка, решение 27.12)
 */
function keepBooking(row, rec, { fix, diff }) {
  if (row.kind !== 'booking' || fix.kind !== 'issue' || !secondIssue(row, JSON.stringify(dataOf(row, fix)))) return { fix, diff };
  return { fix: { ...fix, kind: rec.kind }, diff: diff.filter((k) => k !== 'kind') };
}

/** Данные сообщения по исправленной записи (заметки и прочее — как были) */
export function dataOf(row, fix) {
  const data = parse(row.data, {});
  const old = data.plates || [];
  const rec = recordOf(row);
  const modelOf = (pl) => old.find((x) => x.plate === pl && x.model)?.model || null;
  const used = new Set([...fix.main, fix.from, fix.to].filter(Boolean));
  const plates = [
    ...fix.main.map((pl) => ({ plate: pl, role: 'main', model: modelOf(pl) || (fix.main.length === 1 ? rec.model : null) })),
    fix.from && { plate: fix.from, role: 'from', model: modelOf(fix.from) },
    fix.to && { plate: fix.to, role: 'to', model: modelOf(fix.to) },
    ...old.filter((x) => ['mention', 'later'].includes(x.role) && !used.has(x.plate))
  ].filter(Boolean);
  const fields = { ...(data.fields || {}) };
  if (fix.parts && JSON.stringify(partSig(fix.parts)) !== JSON.stringify(partSig(rec.parts))) setParts(row, fix, fields, plates);
  if (fix.dFrom) fields.from = fix.dFrom;
  if (fix.dTo) fields.to = fix.dTo;
  for (const [k, keys] of moneyKeys(fix.kind)) {
    const m = fix[k];
    const back = isBack(fix.kind);
    const was = moneyOf(fields, keys, back);
    if (!m || (was && was.amount === m.amount && was.currency === m.currency)) continue;
    const money = [...(fields.money || [])];
    const i = money.indexOf(moneyRow(fields, keys, back));
    const entry = { key: i >= 0 ? money[i].key : keys[0], label: i >= 0 ? money[i].label : k, amounts: [{ amount: m.amount, currency: m.currency }],
      text: i >= 0 ? money[i].text : `${k}: ${m.amount} ${m.currency}`, analyst: true };
    if (i >= 0) money[i] = entry; else money.push(entry);
    fields.money = money;
  }
  const plate = fix.main[0] || fix.to || null;
  if (fix.km && fix.km !== rec.km) fields.mileage = [{ km: fix.km, plate }, ...(fields.mileage || []).slice(1)];
  if (fix.fuel !== null && fix.fuel !== undefined && fix.fuel !== rec.fuel) fields.fuel = [{ percent: fix.fuel, plate }, ...(fields.fuel || []).slice(1)];
  return { ...data, plates, fields };
}

/** Части аренды — в запись, как их записал бы Наблюдатель (journal/parse.js: addPart, markBlocks) */
function setParts(row, fix, fields, plates) {
  const soon = iso(Date.parse(row.ts) + BKK_MS + DAY_MS).slice(0, 10);
  const seen = new Set();
  for (const p of fix.parts) {
    if (!p.plate || seen.has(p.plate)) continue;
    seen.add(p.plate);
    // В отчёте о выдаче машина следующей части ещё не выдана: это бронь
    const role = fix.kind === 'issue' && seen.size > 1 && p.from > soon ? 'later' : 'main';
    const at = plates.find((x) => x.plate === p.plate);
    if (at) Object.assign(at, { role, model: at.model || p.model }); else plates.push({ plate: p.plate, model: p.model, role });
  }
  // Оплата одна на все части: сумма, прочитанная под второй машиной, — не только её
  fields.money = (fields.money || []).map(({ plate: _, ...m }) => m);
  plates.sort((a, b) => Number(b.plate === fix.parts[0].plate) - Number(a.plate === fix.parts[0].plate));
  fields.blocks = fix.parts.slice(1).map((p, i) => ({ plate: p.plate, ...(p.plate ? {} : { model: p.model }), from: p.from, to: p.to, same: true,
    ...(p.plate && fix.parts.slice(0, i + 1).some((x) => x.plate === p.plate) ? { again: true } : {}) }));
}

/** Как Наблюдатель: операция без нужного госномера (или замена без «куда») — «не понял» */
export function statusOf(kind, plates, was) {
  if (was === 'ignored') return 'ignored';
  if (!OPERATION_KINDS.includes(kind)) return 'ok';
  const needsPlate = !['booking', 'cancel', 'payment', 'service'].includes(kind);
  const changeOk = !SWAP.has(kind) || plates.some((p) => p.role === 'to');
  return (needsPlate && !plates.some((p) => !['mention', 'later'].includes(p.role))) || !changeOk ? 'review' : 'ok';
}

/* ------------------------------------------------------------ ИИ */

const str = (description) => ({ type: 'string', description });
const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['id', 'verdict', 'kind', 'event', 'plate', 'plateFrom', 'plateTo', 'from', 'to', 'parts', 'deposit', 'depositCur', 'rent', 'delivery', 'km', 'fuel',
          'action', 'until', 'nextKm', 'works', 'amount', 'currency', 'dir', 'category', 'corrects', 'question', 'confidence', 'why'],
        properties: {
          id: str('Message id as given (M1, M2…)'),
          verdict: { type: 'string', enum: ['ok', 'fix', 'unclear', 'chat'] },
          kind: { type: 'string', enum: [...AI_KINDS, OTHER], description: 'The right kind of the message; other — an event none of the kinds describes' },
          event: str('Only for kind other: what happened, in 3–8 simple English words for the staff («client left the helmet»). Else empty'),
          plate: str('Main vehicle plate digits (2–5 digits after #) or empty'),
          plateFrom: str('Only for changed / change_task: the old vehicle plate, else empty'),
          plateTo: str('Only for changed / change_task: the new vehicle plate, else empty'),
          from: str('Start date YYYY-MM-DD from the text, or empty'),
          to: str('End / return date YYYY-MM-DD from the text, or empty'),
          parts: { type: 'array', description: 'Only for a booking or issue where the client changes vehicles during the same rent: every part in order. Else an empty list',
            items: { type: 'object', additionalProperties: false, required: ['plate', 'model', 'from', 'to'], properties: {
              plate: str('Plate digits of this part, or empty when the text gives only the model'), model: str('Model as written, or empty'),
              from: str('First day of this part YYYY-MM-DD'), to: str('Last day of this part YYYY-MM-DD') } } },
          deposit: str('Deposit amount, digits only, as written in the text, or empty'),
          depositCur: str('Deposit currency: THB, USD, EUR, RUB or empty'),
          rent: str('Rent amount from the «Rent» line, digits only, as written, or empty'),
          delivery: str('Delivery fee, digits only, as written, or empty'),
          km: str('Mileage (odometer) in km, digits only, or empty'),
          fuel: str('Fuel level in %, digits only, or empty'),
          action: { type: 'string', enum: ACTIONS, description: 'What the portal must do for a message that is not a standard report (see rules), else none' },
          until: str('For repair_until: the day the repair ends, YYYY-MM-DD, else empty'),
          nextKm: str('For service: next service at this mileage, digits, else empty'),
          works: { type: 'array', items: { type: 'string', enum: WORKS }, description: 'For service: works done' },
          amount: str('For money or delivery: the sum, digits only, else empty'),
          currency: str('For money or delivery: THB, USD, EUR, RUB or empty'),
          dir: { type: 'string', enum: ['in', 'out', ''], description: 'For money: in — company received, out — company paid' },
          category: str('For money: fuel, repair, wash, delivery, office, salary, other (out) or rent, extension, delivery, deposit, other (in)'),
          corrects: str('Only when this message corrects an earlier message from its context: that message (P1, P2…), and all fields above describe the corrected earlier report. Else empty'),
          question: str('For ask: one short question in English to the author about what is missing; for breakdown: the problem in a few words'),
          confidence: { type: 'integer', description: 'How sure you are that your version is right, 0–100' },
          why: str('One short sentence in Russian for the owner: what is wrong in the record (or what to do) and why')
        }
      }
    }
  }
};

const SYSTEM = `You check the Observer — a program that reads the WhatsApp work group of a vehicle rental company in Phuket
(scooters, motorbikes, cars) and turns every message into a record: kind of operation, vehicle plate(s), dates, sums, mileage, fuel.
Staff write reports in English by templates; the first line is the kind:
- booking — «Booking …» (a new booking);
- cancel — the client's booking is cancelled («Booking cancelled», «The client canceled the booking»); it is never a booking;
- issue — «Rented …» (the vehicle is handed to the client);
- return — «Accepted …» (the vehicle came back);
- pickup_task — «To pick up …»; change_task — «To change …» (tasks for couriers);
- changed — «Changed …» (vehicle swapped: plateFrom → plateTo); reschedule — «Change the date/time …»;
- extension — «Extension …»; payment — «Payment / Monthly payment / Extra payment …»;
- service — «Need service / Service …» (repair);
- note — ordinary chat, not an operation;
- other — something happened with a booking, a rental, a vehicle or money, but none of the kinds above describes it. Never pick
  the nearest kind by the first word: say other and describe the event in «event».
Plates are 2–5 digits after «#». Dates are in the text (From / To / Date / Return …). Sums: «Deposit: 5000 THB», «Rent: 12000», «Delivery: 500».
In return and pickup_task the client gives the vehicle back, so the same fields mean other lines: deposit is the deposit given
back («Returned: 15,000», «To return: 6,000»), delivery is the pick-up fee («Pick up: 500», «Received: 500 (pick up)»), rent is
empty, from and to are empty. Other lines of a return (extra days, fuel, overtime) have no field: they are recorded, not missing.

For each message compare its text with the Observer's record:
- ok — the record is right; fix — the record is wrong (give the right values); unclear — the text does not say enough;
- chat — just talk («ok», «thanks», questions between staff), nothing for the portal.
Fill kind, plates, dates, deposit/rent/delivery, km, fuel as the TEXT says (empty when the text has none).
Rules: values come from the message text. Never invent plates, dates or sums: if the text has no plate, plate is empty.
A vehicle named only in a side note is not the vehicle of the report («you can deliver this one first, and then pick up the Hypermotard #1788»,
«deposit was moved to MG #744»): compare it with the model in the header; when they differ and the header has no plate, plate is empty.
«Date: 25.12, Day: 2» without an end date: give the end date those days lead to. «Price: 1.780 * 2 = 3.560»: rent is 3560.
One rent with vehicle changes («Jan 04 - 10: Xmax #4596, Jan 10 - 24: ADV #284, Jan 24 - Feb 04: Xmax #4596 again», or a second
model with its own From / To under the first one): list every part in «parts» in order — the same vehicle may come twice; from and to
are the dates of the FIRST part, plate is the first vehicle, sums are for the whole rent. The record shows such a rent as parts=…:
when these parts match the text, it is right. Two separate rents with their own sums are not parts.
Staff write with typos: «3.01.217» is 3 January 2027, «20.20.26» with «8 days» is the date those 8 days give, «Reservation» is
a booking, «Depositv» is the deposit. Read what they meant.

«Context» after a message is what the portal knows: rents and bookings of the vehicle (clients by the last 4 digits of the
phone), Avtoprokat bookings, earlier messages of the same author. Use it to understand the message and to notice mistakes:
- a plate that is not in the fleet, while the same model with a similar plate has a booking or rent of this very client —
  give that plate; when the client is another one, lower the confidence;
- dates that differ from the booking of the same client may be a new agreement: trust the text, unless it is an obvious typo;
- «Correction …», «Sorry, wrong …», «change to …» right after a report corrects that report: put its number in «corrects»
  (P1, P2…), give the corrected values of THAT report (its kind, dates and sums stay unless the correction changes them)
  and use verdict fix. A new separate operation is not a correction.
Context is never a source of sums.
Sums and km exactly as written (digits only, no thousands separators). Dates as YYYY-MM-DD; the year is the year of
the message time (December → January means the next year).

action — what the portal must do when the message is not a standard report (or a «service» report):
- repair_until — a vehicle went to repair and the text says until when («ready in 4–5 days» → the later day; «until 20.12»);
- repair_done — the repair is finished, the vehicle is ready;
- service — maintenance done (oil, filters, brakes, tires): works + km + nextKm («next service at 61 000 km»);
- breakdown — a client's vehicle broke down / does not work (the client needs another vehicle);
  a part listed under «Known ordered parts» of that vehicle is NOT a breakdown: the company already ordered it and rents the vehicle without it;
- delivery — «to deliver / отвезти» a vehicle to a client (plate, date, sum to collect in amount);
- money — money moved without a report (fuel paid, wash, received cash …): amount, currency, dir, category;
- ask — a report misses something important (no plate, no dates): put a short English question in «question»;
- none — nothing else to do.
confidence — how sure you are that your version is right. «why» — one short sentence in Russian.`;

const recLine = (r) => [
  `kind=${r.kind}`, r.status === 'review' ? '(Observer did not understand it)' : '',
  r.main.length ? `plate=${r.main.map((p) => `#${p}`).join(', ')}` : 'plate=none',
  r.from || r.to ? `from_plate=${r.from ? `#${r.from}` : '?'} to_plate=${r.to ? `#${r.to}` : '?'}` : '',
  r.dFrom ? `from=${r.dFrom}` : '', r.dTo ? `to=${r.dTo}` : '',
  r.parts ? `parts=${r.parts.map((p) => `${p.plate ? `#${p.plate}` : `${p.model || 'vehicle'} (no plate)`} ${p.from}..${p.to}`).join(' → ')}` : '',
  ...MONEY.map(([k]) => (r[k] ? `${k}=${r[k].amount} ${r[k].currency}` : '')),
  r.km ? `km=${r.km}` : '', r.fuel !== null && r.fuel !== undefined ? `fuel=${r.fuel}%` : ''
].filter(Boolean).join(' ');

async function askAi(rows, now = Date.now()) {
  const { askStructured } = await import('./ai/claude.js');
  // Заказанные детали («🛒 Заказ запчастей»): их нехватка — не поломка у клиента
  const { openPartsByVehicle } = await import('./serviceJobs.js');
  const parts = openPartsByVehicle();
  const idByPlate = new Map(listVehicles().map((v) => [keyOf(v.plate), v.id]));
  const knownOf = (plates) => plates.flatMap((p) => (parts.get(idByPlate.get(keyOf(p))) || []).flatMap((o) => o.items.map((x) => x.name)));
  const text = rows.map((r, i) => {
    const rec = recordOf(r);
    const known = knownOf(rec.main || []);
    const added = parse(r.data, {}).analystAdd;
    let context = [];
    try { context = contextOf(r, { now }); } catch (err) { console.error(`Group reader context ${r.id}:`, err.message); }
    return [
      `M${i + 1} (${new Date(Date.parse(r.ts) + BKK_MS).toISOString().slice(0, 16).replace('T', ' ')} Phuket time)`,
      `Text: """${maskPhones(clip(r.text, 1500))}"""`,
      added ? `The author added later (answer to our bot): """${maskPhones(clip(added, 400))}"""` : '',
      `Observer record: ${recLine(rec)}`,
      known.length ? `Known ordered parts: ${known.slice(0, 10).join('; ')}` : '',
      context.length ? `Context:\n${context.map((x) => `- ${x}`).join('\n')}` : ''
    ].filter(Boolean).join('\n');
  }).join('\n\n');
  const { result } = await askStructured({ system: SYSTEM, content: [{ type: 'text', text }], schema: SCHEMA,
    purpose: 'analyst_observer', bot: 'analyst', effort: 'medium', staff: null });
  return Array.isArray(result?.items) ? result.items : [];
}

/* ------------------------------------------------------------ Проверка */

let running = false;

/**
 * Проверить сообщения группы за 60 дней, которые ещё не проверяли (сначала новые).
 * propose — как у Аналитика (analyst.js: proposeNow): уверен — делает, нет — спрашивает.
 * ask — для тестов: вместо ИИ (rows → items); askAuthor — для тестов: вместо вопроса автору в группе.
 * ids — только эти сообщения (сразу после отправки, groupReader.js), since — не старше этого времени (мс).
 * { checked, ok, fixed, asked, unclear, chat, answer, parsed, author }
 */
export async function checkObserver({ now = Date.now(), propose, ask = null, askAuthor = null, askNow = null, ids = null, since = null } = {}) {
  if (running) return { busy: true };
  if (!ask) {
    const allowed = aiAllowed('analyst');
    if (!allowed.ok) return { off: allowed.code };
  }
  running = true;
  const out = { checked: 0, ok: 0, fixed: 0, asked: 0, unclear: 0, chat: 0, answer: 0, parsed: 0, author: 0 };
  const ctx = { oldAsked: 0, askAuthor, askNow };
  try {
    ctx.oldAsked = q().oldOpen.get(iso(now - SELF_FIX_MS)).n;
    const all = ids ? [...new Set(ids)].map((id) => q().one.get(id)).filter(Boolean)
      : q().msgs.all(iso(since ?? now - WINDOW_MS), iso(now), MAX_RUN * 3);
    const rows = [];
    // Без ИИ: переписка и ответы на вопросы бота — проверены
    for (const row of all) {
      if (rows.length >= MAX_RUN) break;
      // Отмену брони читает и выполняет код (cancelReport.js): ИИ её не меняет и ничего о ней не спрашивает
      const cancelled = row.kind === 'cancel' && Boolean(parse(row.data, {}).fields?.cancel);
      const verdict = isBotAnswer(row) ? 'answer' : cancelled ? 'ok' : !worthChecking(row) ? 'chat' : null;
      if (verdict) {
        q().addCheck.run(row.id, iso(now), row.ts, verdict, row.kind === 'note' ? 'note' : row.status, 0);
        out.checked += 1;
        out[verdict] += 1;
        continue;
      }
      // «Correction / Honda CRV #7323» — номер в отчёте меняет код, ещё до ИИ; больше в сообщении ничего нет — готово (решение 27.12)
      if (propose && await correctPlate(row, propose, now) === 'done') {
        q().addCheck.run(row.id, iso(now), row.ts, 'ok', row.kind === 'note' ? 'note' : row.status, 99);
        out.checked += 1;
        out.ok += 1;
        continue;
      }
      // «Заплатил из своих» узнал код (journal/ownMoney.js): расход, сумму и статью подтвердит бухгалтер — ИИ не нужен (решение 28.12)
      if (propose && row.kind === 'note' && await askOwnMoney(row, propose, now)) {
        q().addCheck.run(row.id, iso(now), row.ts, 'ok', 'note', 99);
        out.checked += 1;
        out.ok += 1;
        continue;
      }
      rows.push(row);
    }
    for (let i = 0; i < rows.length; i += BATCH) {
      // Вопросов по старым сообщениям уже много — старые ждут ответов владельца (не проверяем, чтобы не платить зря)
      let part = rows.slice(i, i + BATCH);
      if (ctx.oldAsked >= OLD_ASK_CAP) part = part.filter((r) => now - Date.parse(r.ts) <= SELF_FIX_MS);
      if (!part.length) break;
      let items;
      try { items = await (ask || askAi)(part, now); } catch (err) {
        console.error('Analyst observer check:', err.code || err.message);
        break;
      }
      const byId = new Map(items.map((x) => [String(x.id), x]));
      for (const [n, row] of part.entries()) {
        const a = byId.get(`M${n + 1}`);
        if (!a) { missed(row, now); continue; }
        const res = await handle(row, a, now, propose, ctx);
        if (!res) continue;
        out.checked += 1;
        out[res] = (out[res] || 0) + 1;
      }
    }
  } finally {
    running = false;
  }
  if (out.checked) {
    console.log(`Analyst checked the Observer: ${out.checked} messages — ${out.ok} right, ${out.fixed} fixed, ${out.parsed} parsed, `
      + `${out.asked} asked, ${out.author} asked the author, ${out.unclear} unclear, ${out.chat + out.answer} chat`);
  }
  return out;
}

/**
 * Одно сообщение — один вопрос: отчёт поправили, ИИ прочитал его ещё раз. Сомнение то же — прежний вопрос остаётся
 * (true), второй не задаём; другое или сомнений нет — прежний вопрос снимаем
 */
function sameDoubt(row, p = null) {
  const sigFix = (d) => JSON.stringify([[...(d.diff || [])].sort(), sigOf(d.fix || {}), sig2Of(d.fix || {})]);
  let same = false;
  for (const h of q().openObs.all(`msg:${row.id}`)) {
    const d = parse(h.data, {});
    if (d.corrBy) continue;   // поправка другим сообщением — свой вопрос
    if (p && !same && obsStillValid(d) && sigFix(d) === sigFix(p.data)) { same = true; continue; }
    q().hypGone.run(nowIso(), h.id);
  }
  return same;
}

/** Поправка номера — analystPlates.js (он сам читает отсюда, поэтому подключаем при вызове). Ошибка — сообщение прочитает ИИ */
async function correctPlate(row, propose, now) {
  try { return await (await import('./analystPlates.js')).correctPlate(row, propose, now); } catch (err) {
    console.error(`Correction ${row.id}: failed, the AI will read it:`, err.message);
    return null;
  }
}

/** Сотрудник заплатил за компанию своими деньгами → вопрос бухгалтеру, если такого расхода в «Финансах» ещё нет */
async function askOwnMoney(row, propose, now) {
  const own = parse(row.data, {}).fields?.ownMoney;
  if (!own?.amount || now - Date.parse(row.ts) > SELF_FIX_MS) return false;
  const p = fromMessage(row, { action: 'money', dir: 'out', amount: own.amount, currency: own.currency, category: own.about, plate: ownPlate(row) }, { now, conf: 90 });
  if (!p) return false;
  p.data.own = true;
  if (!cashExists(p.data)) await propose(p);
  return true;
}
/** Машина в таком сообщении — только если она одна */
function ownPlate(row) {
  const plates = [...new Set((parse(row.data, {}).plates || []).map((x) => x.plate))];
  return plates.length === 1 ? plates[0] : '';
}

const PLATE_ASK_RE = /\bplate\b|\bwhich\s+(?:vehicle|car|bike|scooter|motorbike)\b|\bin\s+(?:our|the)\s+fleet\b/i;

async function handle(row, a, now, propose, ctx) {
  const rec = recordOf(row);
  const conf = Math.max(0, Math.min(99, Math.round(Number(a.confidence) || 0)));
  const recStatus = row.kind === 'note' ? 'note' : row.status;
  const mark = (verdict) => { q().addCheck.run(row.id, iso(now), row.ts, verdict, recStatus, conf); return verdict; };
  const old = now - Date.parse(row.ts) > SELF_FIX_MS;
  if (a.verdict === 'chat') { sameDoubt(row); return mark('chat'); }
  if (a.verdict === 'unclear' && (!a.action || a.action === 'none')) return mark('unclear');
  const run = async (p) => {
    const r = propose ? await propose(p) : 'skipped';
    if (r === 'asked' && old) ctx.oldAsked += 1;
    // Сомнение в свежем отчёте — автору сразу, без очереди старых вопросов
    if (r === 'asked' && !old && p.kind === 'obs') await askNow(p.key, ctx, now);
    return r;
  };
  let verdict = null;
  // 1. Запись Наблюдателя: вид, номер, даты, суммы, пробег, топливо
  const target = correctedOf(row, a);
  if (target) return mark(await handleCorrection(row, target, a, conf, now, run));
  // 0. Вида отчёта для этого события у портала нет
  if (a.kind === OTHER) return mark(await handleOther(row, rec, a, conf, now, run));
  dropEvent(row.id);
  // Возврат раньше выдачи: верный срок ищем в заявке и переписке клиента, а не верим догадке ИИ (решение 26.12)
  const dates = impossibleProposal(row, now, { said: { from: a.from, to: a.to } });
  if (dates) return mark(await handleDates(row, rec, dates, a, { old, now, ctx, run }));
  const { fix, diff } = keepBooking(row, rec, keepDeposit(row, rec, keepPlate(row, rec, aiFix(rec, a, textOf(row), reportFacts(row)))));
  if (a.verdict === 'fix' && diff.length) {
    if (old && ctx.oldAsked >= OLD_ASK_CAP) return null;   // подождёт: вопросов по старым и так много
    const p = await fixProposal(row, rec, fix, diff, a, conf, now);
    const r = sameDoubt(row, p) ? 'exists' : await run(p);
    verdict = r === 'applied' ? 'fixed' : r === 'asked' || r === 'planned' || r === 'exists' ? 'asked' : null;
  } else if (!old) {
    // Записано как в тексте, но текст сам себе противоречит («10 days», а даты на 22 дня) — знает только автор
    const doubt = selfDoubt(row, rec, dayHabit(row));
    if (doubt) {
      const p = await fixProposal(row, rec, { ...rec, dTo: doubt.dTo }, ['dTo'], { why: `В отчёте ${doubt.days} дн., а даты — на ${doubt.span + 1} дн.` }, 60, now);
      p.data.sense = ['days'];
      const r = sameDoubt(row, p) ? 'exists' : await run({ ...p, ask: true });
      if (r === 'asked' || r === 'exists') verdict = 'asked';
    } else sameDoubt(row);
  }
  // 2. Не отчёт по шаблону (или «сервис»): ремонт, сервисная книжка, поломка, доставка, деньги
  const action = ACTIONS.includes(a.action) ? a.action : 'none';
  if (action !== 'none' && action !== 'ask' && (ACT_KINDS.has(row.kind) || row.status === 'review')) {
    const p = fromMessage(row, { ...a, plate: a.plate || fix.main[0] || fix.to || '' }, { now, old, conf });
    if (p && !(p.kind === 'cash' && cashExists(p.data))) {
      const r = await run(p);
      if (r === 'applied') verdict = verdict === 'asked' ? 'asked' : 'parsed';
      else if (r === 'asked' || r === 'planned' || r === 'exists') verdict = verdict || (p.kind === 'cash' ? 'parsed' : 'asked');
    } else if (p) verdict = verdict || 'parsed';   // деньги уже в «Финансах»
  }
  // 3. Не хватает данных — вопрос автору ответом на его сообщение (только свежие: старое уже не вспомнят)
  if (action === 'ask' && !old && verdict !== 'asked' && clip(a.question, 300)) {
    const { askAboutMessage, asksMissing } = await import('./analystQuestions.js');
    // Чего не хватает в отчёте (номер, даты, контакт) — об этом бот спрашивает сам, второй вопрос не нужен
    // Номер уже исправлен — о нём тоже не спрашиваем
    const known = asksMissing(q().msg.get(row.id), now) || (PLATE_ASK_RE.test(a.question) && Boolean(plateFixOf(row.id)));
    const ok = !known && await (ctx.askAuthor || askAboutMessage)(row, clip(a.question, 300), now);
    if (ok) verdict = verdict || 'author';
  }
  if (verdict) return mark(verdict);
  return mark(a.verdict === 'unclear' ? 'unclear' : 'ok');
}

/**
 * Отчёт, где возврат раньше выдачи. Срок подтвердил клиент — исправляет сам, остальное в записи проверяет как обычно.
 * Нет — вопрос автору с возможными сроками; прочие сомнения ждут ответа (одно сообщение — один вопрос)
 */
async function handleDates(row, rec, p, a, { old, now, ctx, run }) {
  if (p.none) {
    if (old) return 'unclear';
    const { askAboutMessage } = await import('./analystQuestions.js');
    const day = (d) => `${d.slice(8)}.${d.slice(5, 7)}`;
    const ok = await (ctx.askAuthor || askAboutMessage)(row, `The return date is before the start date (${day(p.from)}–${day(p.to)}). What are the right dates?`, now);
    return ok ? 'author' : 'unclear';
  }
  sameDoubt(row);
  const r = await run(p);
  if (r !== 'applied') return r === 'skipped' ? 'unclear' : 'asked';
  const fresh = { ...q().msg.get(row.id), quoted_text: row.quoted_text };
  const now2 = recordOf(fresh);
  const { fix, diff } = keepDeposit(fresh, now2, keepPlate(fresh, now2, aiFix(now2, { ...a, from: now2.dFrom, to: now2.dTo, parts: [] }, textOf(fresh), reportFacts(fresh))));
  if (a.verdict !== 'fix' || !diff.length) return 'fixed';
  const next = await run(await fixProposal(fresh, now2, fix, diff, a, Math.max(0, Math.min(99, Math.round(Number(a.confidence) || 0))), now));
  return next === 'asked' || next === 'exists' ? 'asked' : 'fixed';
}

/**
 * Портал посчитал сообщение операцией (бронь, выдача…), а это другое событие: запись — просто сообщение. Уверен — сам,
 * нет — вопрос автору словами («what happened here?»). Переписку не спрашиваем. Случай — в «Обучение» (newEvents.js)
 */
async function handleOther(row, rec, a, conf, now, run) {
  const event = clip(a.event || a.why, 160);
  noteEvent(row, event, row.kind);
  if (!OPERATION_KINDS.includes(rec.kind) || rec.kind === 'cancel') { sameDoubt(row); return 'ok'; }
  const p = await fixProposal(row, rec, { ...rec, kind: 'note' }, ['kind'], a, conf, now);
  p.data.event = event;
  const r = sameDoubt(row, p) ? 'exists' : await run(p);
  return r === 'applied' ? 'fixed' : r === 'skipped' ? 'unclear' : 'asked';
}

// Доходы и расходы отчёта в «Финансах» (залог — не доход: он вернётся клиенту)
const FIN_KEYS = ['revenue', 'moneyIn', 'moneyOut', 'cashIn', 'prepaid', 'debt'];
/** Исправление не меняет доходы и расходы отчёта в «Финансах» */
async function sameFinance(row, fix) {
  const { moneyOf: finOf, currentRates } = await import('./finance.js');
  const { rates } = currentRates();
  const was = finOf(row, rates);
  const now = finOf({ ...row, kind: fix.kind, data: JSON.stringify(dataOf(row, fix)) }, rates);
  return FIN_KEYS.every((k) => Math.abs((was[k] || 0) - (now[k] || 0)) < 1);
}

/** Новая запись доказана самим текстом отчёта, и доходы с расходами от неё не меняются → исправляет сам */
async function proven(row, rec, fix, diff) {
  const blocks = parse(row.data, {}).fields?.blocks || [];
  // В отчёте две машины со своими суммами — чья сумма, решает автор
  if (blocks.length || !provenByText(rec, fix, diff, textOf(row), reportFacts(row))) return false;
  try { return await sameFinance(row, fix); } catch (err) {
    console.error(`Analyst ${row.id}: Finance check failed:`, err.message);
    return false;
  }
}

/** Исправить запись: сам — когда ИИ уверен и всё сошлось со здравым смыслом или так написано в отчёте; иначе вопрос автору */
async function fixProposal(row, rec, fix, diff, a, conf, now) {
  const old = now - Date.parse(row.ts) > SELF_FIX_MS;
  const sense = senseOf(row, fix, diff, { now });
  const plate = fix.to || fix.main[0] || rec.to || rec.main[0] || '';
  const byText = !sense.length && await proven(row, rec, fix, diff);
  return {
    key: keyOfMsg(row), rule: byText ? 'obs_text' : 'obs_fix', kind: 'obs', target: `msg:${row.id}`, confidence: byText ? OBS_RULES.obs_text : conf,
    // В сообщении старше 2 дней сам правит только даты, пробег и топливо (и то, что прямо написано в отчёте):
    // деньги, машины и вид уже сверены людьми
    ask: !byText && (sense.length > 0 || (old && diff.some((k) => !OLD_SELF.has(k)))),
    data: { messageId: row.id, ts: row.ts, author: clip(row.author_name, 40) || null, text: clip(textOf(row), 600),
      plate: plate || null, model: rec.model, record: rec, fix, diff, aiWhy: clip(a.why, 240) || null, aiConf: conf, sig: sigOf(rec), sig2: sig2Of(rec),
      ...(sense.length ? { sense: [...sense], ...(sense.odd ? { odd: sense.odd } : {}) } : {}) }
  };
}

/**
 * Открытый вопрос «как верно записать отчёт», на который отвечает сам текст: предложение исправить запись, или null.
 * Для разовой правки (#494): вопросы, заданные до этого правила
 */
export async function provenFix(d, now = Date.now()) {
  if (d.dateTypo || d.typo || d.corrBy || !obsStillValid(d)) return null;
  const row = q().msg.get(d.messageId);
  const rec = recordOf(row);
  const fix = { ...d.fix };
  for (const k of ['deposit', 'delivery']) if ((d.diff || []).includes(k) && fix[k]) fix[k] = moneyInText(k, fix[k].amount, textOf(row)) || fix[k];
  const p = await fixProposal(row, rec, fix, d.diff || [], { why: d.aiWhy }, d.aiConf || 0, now);
  return p.rule === 'obs_text' ? p : null;
}
/** Вопрос снят: запись исправил сам Аналитик */
export const markFixed = (messageId) => q().setCheck.run('fixed', messageId);
/** Вопрос снят: спрашивать не о чем, запись верна */
export const markRight = (messageId) => q().setCheck.run('ok', messageId);

/**
 * Открытый вопрос «как верно записать отчёт» — заново по правилам 25.12 (#514): что из прочитанного ИИ всё ещё
 * отличается от записи. null — вопрос не этого вида или запись уже поменяли; { none: true } — спрашивать не о чем;
 * иначе предложение: rule 'obs_text' — ответ есть в тексте, 'obs_fix' — остаётся вопросом
 */
export async function askedAgain(d, now = Date.now()) {
  if (d.dateTypo || d.typo || d.corrBy || (d.sense || []).includes('days')) return null;
  const row = q().msg.get(d.messageId);
  if (!row || (row.edited_by && row.edited_by !== ANALYST)) return null;
  const rec = recordOf(row);
  // Вид, машины и даты — те же, что при вопросе (суммы возврата теперь берутся из других строк)
  if (sigOf(rec) !== d.sig) return null;
  const f = d.fix || {};
  const has = (...k) => k.some((x) => (d.diff || []).includes(x));
  const said = { kind: f.kind, plate: has('plate') ? f.main?.[0] : '', plateFrom: f.from, plateTo: f.to, from: has('dFrom') ? f.dFrom : '', to: has('dTo') ? f.dTo : '',
    depositCur: f.deposit?.currency, km: has('km') ? f.km : '', fuel: has('fuel') ? f.fuel : '', why: d.aiWhy };
  for (const k of ['deposit', 'rent', 'delivery']) said[k] = has(k) ? f[k]?.amount : '';
  const { fix, diff } = aiFix(rec, said, textOf(row), reportFacts(row));
  return diff.length ? fixProposal(row, rec, fix, diff, said, d.aiConf || 0, now) : { none: true };
}

/** Поправка к прошлому отчёту («Correction …»): какой отчёт исправляют, или null */
function correctedOf(row, a) {
  const m = /^P(\d+)$/i.exec(String(a.corrects || '').trim());
  const prev = m ? previousOf(row)[Number(m[1]) - 1] : null;
  const p = prev ? q().msg.get(prev.id) : null;
  // Исправленный человеком отчёт не трогаем
  return p && OPERATION_KINDS.includes(p.kind) && !(p.edited_by && p.edited_by !== ANALYST) ? p : null;
}

/** Поправка: новые значения — в исправляемый отчёт, сама она не операция. Итог проверки этого сообщения */
async function handleCorrection(row, target, a, conf, now, run) {
  const rec = recordOf(target);
  const both = { ...target, text: `${textOf(target)}\n${textOf(row)}` };
  const { fix, diff } = aiFix(rec, a, both.text, reportFacts(target));
  let verdict = 'ok';
  if (diff.length) {
    const p = await fixProposal(both, rec, fix, diff, a, conf, now);
    // Ключ — по самой поправке: у одного отчёта их может быть несколько
    p.key = `obs:${target.id}:c:${row.id}`;
    p.data.corrBy = row.id;
    const r = await run(p);
    verdict = r === 'applied' ? 'fixed' : r === 'skipped' ? 'ok' : 'asked';
  }
  // Код принял поправку за отдельную операцию (вторая бронь или выдача) — это заметка
  const own = recordOf(row);
  if (OPERATION_KINDS.includes(own.kind) && conf >= OBS_RULES.obs_fix && verdict !== 'asked') {
    const p = await fixProposal(row, own, { ...own, kind: 'note' }, ['kind'], { why: 'Это поправка к прошлому отчёту, а не новая операция' }, conf, now);
    await run(p);
  }
  return verdict;
}

/** ИИ не ответил про сообщение дважды — «не понял»: иначе спрашивали бы его (и платили) каждые 5 минут */
const misses = new Map();
function missed(row, now) {
  const n = (misses.get(row.id) || 0) + 1;
  misses.set(row.id, n);
  if (n < 2) return;
  misses.delete(row.id);
  q().addCheck.run(row.id, iso(now), row.ts, 'unclear', row.kind === 'note' ? 'note' : row.status, 0);
}

/** Вопрос по записи свежего отчёта — в рабочую группу сразу */
async function askNow(key, ctx, now) {
  const h = q().hypByKey.get(key);
  if (!h) return;
  try {
    if (ctx.askNow) await ctx.askNow(h.id, now);
    else await (await import('./analystQuestions.js')).askHypNow(h.id, now);
  } catch (err) { console.error(`Analyst ${key}: question to the author failed:`, err.message); }
}

/** Ответ автора дописан в сообщение — проверить его ещё раз на ближайшей проверке */
export function recheckMessage(id) {
  q().dropCheck.run(id);
}

/* ------------------------------------------------------------ Действие, отмена, ответ */

/** Запись не меняли с проверки (и не исправлял человек) */
export function obsStillValid(d) {
  const row = q().msg.get(d.messageId);
  if (!row || (row.edited_by && row.edited_by !== ANALYST)) return false;
  const rec = recordOf(row);
  // sig2 (суммы, пробег, топливо) — у вопросов с 13.12; у старых только sig
  if (sigOf(rec) !== d.sig) return false;
  // У возврата до 25.12 суммы искали в строках выдачи: такой вопрос тоже ещё в силе
  return !d.sig2 || sig2Of(rec) === d.sig2 || (isBack(row.kind) && sig2Of(recordOf(row, MONEY)) === d.sig2);
}
const fullSig = (r) => `${sigOf(r)}|${sig2Of(r)}`;

/** Исправить запись: by — Аналитик (сам) или владелец / админ (ответ на вопрос). Для «Отменить» — что было */
export function obsApply(d, by) {
  const row = q().msg.get(d.messageId);
  if (!row) return false;
  // Второй отчёт об одной аренде — повтор (analystSameRent.js)
  if (d.repeatOf) {
    d.before = { kind: row.kind, status: row.status, data: row.data, editedBy: row.edited_by || null, editedAt: row.edited_at || null };
    setRepeat(row.id, d.repeatOf);
    invalidateFleet();
    invalidateStatuses();
    return true;
  }
  if (!d.setData) Object.assign(d, keepBooking(row, d.record || recordOf(row), { fix: d.fix, diff: d.diff || [] }));
  const data = d.setData ? parse(d.setData, {}) : dataOf(row, d.fix);
  const status = statusOf(d.fix.kind, data.plates, row.status);
  d.before = { kind: row.kind, status: row.status, data: row.data, editedBy: row.edited_by || null, editedAt: row.edited_at || null };
  d.after = { kind: d.fix.kind, status, data: JSON.stringify(data) };
  d.fixSig = d.sig2 ? fullSig(recordOf({ ...row, kind: d.fix.kind, status, data: d.after.data })) : sigOf(d.fix);
  setRecord(row.id, { kind: d.fix.kind, status, data, editedBy: by.email, editedAt: nowIso() });
  // Опечатка автора в госномере (analystPlates.js): Наблюдатель записал как написано — он прав; и перепроверка
  // не должна вернуть номер из текста обратно
  // Ошибка автора в месяце (analystDateTypos.js) — тоже не ошибка Наблюдателя
  if (d.typo || d.dateTypo) q().addCheck.run(row.id, nowIso(), row.ts, 'ok', row.status, d.aiConf || 0);
  linkDates(row.id, d.fix);
  // Запись поменялась — статусы машин и парк пересчитать
  invalidateFleet();
  invalidateStatuses();
  return true;
}

/** Заявка привязана к этому отчёту — даты брони в ней те же, что в отчёте */
function linkDates(id, rec) {
  if (rec?.dFrom || rec?.dTo) q().linkDates.run(rec.dFrom || null, rec.dTo || null, `group:${id}`);
}

/** «Отменить»: вернуть запись Наблюдателя (если с тех пор её никто не менял) */
export function obsUndo(d) {
  const row = q().msg.get(d.messageId);
  if (row && d.repeatOf && row.repeat_of === d.repeatOf) {
    unsetRepeat(row.id, d.before.status);
    invalidateFleet();
    invalidateStatuses();
  } else if (row && d.before && row.edited_by === ANALYST && row.data === d.after?.data && row.kind === d.after?.kind) {
    setRecord(row.id, { ...d.before });
    linkDates(row.id, d.record);
    invalidateFleet();
    invalidateStatuses();
  }
  q().setCheck.run('kept', d.messageId);
}

/** Вопрос больше не нужен (запись поменяли): в точность не идёт */
export function obsGone(d) {
  q().setCheck.run('unclear', d.messageId);
}

/** Срок по номеру варианта: 'fix' — первый, 'alt1', 'alt2' — следующие (возможные сроки вместо невозможного) */
const spanOption = (d, a) => (d.dateTypo?.impossible ? d.dateTypo.options?.[a === 'fix' ? 0 : Number(/^alt(\d)$/.exec(a)?.[1] || 99)] || null : null);
/** «Как написано» при возврате раньше выдачи — не ответ: так аренды не бывает */
export const OBS_ANSWERS = (h, a) => (h.data?.dateTypo?.impossible ? Boolean(spanOption(h.data, a)) : ['fix', 'keep'].includes(a));

/** Ответ владельца или админа: 'fix' — как думает ИИ (запись исправлена человеком), 'keep' — Наблюдатель прав */
export function obsDecide(h, a, by) {
  const swap = a === 'keep' && h.data.typo?.swap;
  if (a === 'keep' && !swap) { q().setCheck.run('kept', h.data.messageId); return null; }
  if (!obsStillValid(h.data)) throw new HttpError(409, 'gone');
  // «Да, выдача», а «Rented» об этой аренде уже есть: бронь остаётся бронью, менять нечего
  const row = q().msg.get(h.data.messageId);
  if (a === 'fix' && String(h.data.diff || '') === 'kind' && row && !keepBooking(row, recordOf(row), h.data).diff.length) {
    q().setCheck.run('kept', h.data.messageId);
    return null;
  }
  // Номер верный, клиент пересел: в отчёте появляется прежняя машина («changed from #3136») — её аренда кончилась
  const span = spanOption(h.data, a);
  if (span) Object.assign(h.data, { fix: { ...h.data.fix, dFrom: span.from, dTo: span.to }, dateTypo: { ...h.data.dateTypo, now: span } });
  if (swap) Object.assign(h.data, { fix: { ...h.data.record, from: digits(h.data.typo.now) }, diff: ['plateFrom'] });
  obsApply(h.data, by);
  q().setCheck.run(h.data.typo || h.data.dateTypo ? 'ok' : 'wrong', h.data.messageId);
  return { fix: true };
}

/** Перепроверка своего исправления: человек потом поправил иначе — ошибка; неделю никто не трогал — верно */
export function obsVerdict(a, d, now = Date.now()) {
  const row = q().msg.get(d.messageId);
  if (!row) return null;
  if (row.edited_by && row.edited_by !== ANALYST) {
    const rec = recordOf(row);
    return (d.sig2 ? fullSig(rec) : sigOf(rec)) === d.fixSig ? 'ok' : 'wrong';
  }
  return now - Date.parse(a.applied_at || a.at) > OK_AFTER_MS ? 'ok' : null;
}

/* ------------------------------------------------------------ Расписание */

/** Пора проверять: последний наступивший час из 11, 14, 17, 20 по Пхукету, которого ещё не было сегодня */
export function dueSlot(now = Date.now()) {
  const local = new Date(now + BKK_MS);
  const h = local.getUTCHours();
  const slot = [...OBS_SLOTS].reverse().find((s) => h >= s);
  if (slot === undefined) return null;
  const id = `${local.toISOString().slice(0, 10)}T${slot}`;
  return db.getSetting('analyst.obs_slot') === id ? null : id;
}

/** Раз в 5 минут из обхода Аналитика: в часы проверки — проверить */
export async function observerTick(propose, now = Date.now()) {
  const slot = dueSlot(now);
  if (!slot) return null;
  db.setSetting('analyst.obs_slot', slot);
  return checkObserver({ now, propose });
}

/* ------------------------------------------------------------ Точность */

// Наблюдатель ошибся: исправил Аналитик или владелец
const WRONG = new Set(['fixed', 'wrong']);
// Наблюдатель не понял (или счёл перепиской), а это работа: разобрал Аналитик, спросил автора или владельца
const MISSED = new Set(['fixed', 'wrong', 'parsed', 'author', 'asked']);

/**
 * Точность Наблюдателя за (from, to]. checked — сколько сообщений проверил Аналитик;
 * ok — запись верна; wrong — распознал неверно (исправил Аналитик или владелец);
 * missed — не понял, а это работа; parsed — из них разобрал и внёс Аналитик; asked — ждут ответа владельца;
 * author — Аналитик спросил автора; unclear — ИИ тоже не понял; chat — переписка и ответы на вопросы бота;
 * review — «не понял» сам Наблюдатель. pct — верно / (верно + ошибок + не понял, а это работа)
 */
export function observerAccuracy(fromIso, toIso) {
  const out = { checked: 0, ok: 0, wrong: 0, missed: 0, parsed: 0, asked: 0, author: 0, unclear: 0, chat: 0, review: 0, pct: null };
  let rows = [];
  try { rows = q().stats.all(fromIso, toIso); } catch { return out; }
  for (const r of rows) {
    out.checked += r.n;
    const recognized = r.rec_status === 'ok' || r.rec_status === 'ignored';
    if (r.rec_status === 'review') out.review += r.n;
    if (r.verdict === 'ok' || r.verdict === 'kept') { out.ok += r.n; continue; }
    if (r.verdict === 'chat' || r.verdict === 'answer') { out.chat += r.n; continue; }
    if (r.verdict === 'asked') out.asked += r.n;
    if (r.verdict === 'author') out.author += r.n;
    if (r.verdict === 'unclear') out.unclear += r.n;
    if (recognized && WRONG.has(r.verdict)) out.wrong += r.n;
    else if (!recognized && MISSED.has(r.verdict)) {
      out.missed += r.n;
      if (r.verdict !== 'asked' && r.verdict !== 'author') out.parsed += r.n;
    }
  }
  const judged = out.ok + out.wrong + out.missed;
  out.pct = judged ? Math.round((out.ok / judged) * 100) : null;
  return out;
}

/** Точность низкая: за период оценено (верно + ошибок + пропусков) не меньше 10 и верных меньше 90 % */
export const accuracyLow = (a) => Boolean(a) && a.pct !== null && a.ok + a.wrong + (a.missed || 0) >= 10 && a.pct < OBS_LOW_PCT;

/**
 * Что за неделю прочитали неверно или не поняли — для «Настройки → 🧠 Обучение» (решение владельца 28.12: задачу
 * людям Кадровик больше не ставит). { accuracy, low, list: [{ id, ts, what: 'wrong' | 'missed', verdict, kind }] }
 */
export function observerWeek(now = Date.now(), limit = 40) {
  const from = iso(now - 7 * DAY_MS);
  const accuracy = observerAccuracy(from, iso(now));
  let rows = [];
  try { rows = q().badWeek.all(from, iso(now)); } catch { rows = []; }
  const list = rows.map((r) => {
    const known = r.rec_status === 'ok' || r.rec_status === 'ignored';
    const what = known ? (WRONG.has(r.verdict) ? 'wrong' : null) : MISSED.has(r.verdict) ? 'missed' : null;
    return what && { messageId: r.message_id, ts: r.ts, what, verdict: r.verdict, kind: r.kind || null };
  }).filter(Boolean);
  return { accuracy, low: OBS_LOW_PCT, total: list.length, list: list.slice(0, limit) };
}

/** Точность за сегодня и за 7 дней — для карточки Наблюдателя и Кадровика */
export function observerAccuracyNow(now = Date.now()) {
  const local = new Date(now + BKK_MS);
  const dayStart = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - BKK_MS;
  return { today: observerAccuracy(iso(dayStart), iso(now)), week: observerAccuracy(iso(now - 7 * DAY_MS), iso(now)),
    last: db.getSetting('analyst.obs_slot') || null, low: OBS_LOW_PCT };
}
