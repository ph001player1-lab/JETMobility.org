/**
 * ============================================================================
 * «Деньги на руках»: какие наличные сотрудник получил, а бухгалтер ещё не внесла
 * ============================================================================
 * Раньше сумма считалась с нуля и только росла: принятое прибавлялось автору отчёта, а о сдаче в
 * группе никто не пишет. Теперь это список получений (решение владельца 25.12):
 *   • деньги — на том, кто назван в отчёте («in cash by @…»); не назван — на курьере, если отчёт его, а за
 *     отчётом менеджера — «не указано, кто принял» (он пишет за всех);
 *   • бухгалтер внесла эти деньги в портал — у сотрудника они сданы и лежат в кассе (второй раз не считаем);
 *   • задачи «забрать / привезти», «left amount», «to receive» и повтор того же отчёта — не деньги;
 *   • «cash in office» — сразу касса;
 *   • сотрудник сказал словами «принял», «отдал Джеки», «сдал в кассу» — верим (модуль автопилота «Расходы и касса», apCash.js):
 *     деньги переходят к тому, кому отдали.
 * Считаем с первого дня, когда бухгалтер ведёт отчёт в портале (до него она вела свою таблицу —
 * эти деньги уже в её остатке кассы).
 *
 * Клиентам модуль ничего не пишет и сам ничего в «Финансах» не меняет — только сопоставляет.
 * ============================================================================
 */

import * as db from './db.js';
import { digits } from './util.js';
import { allStaff } from './access.js';
import { lidPhones } from './journal/journal.js';
import { MONEY_KINDS, moneyOf, withoutRepeats, isOwnerName } from './finance.js';
import { twinMap } from './moneyTwins.js';
import { changeOfExpense } from './changeGiven.js';
import { cashHooks } from './apRegistry.js';

const DAY_MS = 86400000;
const TZ_MS = 7 * 3600000;
const SINCE_KEY = 'cash_hand_since';
// Бухгалтер вносит деньги позже отчёта (обычно на следующий день), изредка — раньше
const BEFORE_MS = 1.5 * DAY_MS;
const AFTER_MS = 10 * DAY_MS;
// Та же сумма на другой машине (перепутали номер) — ищем ближе
const OTHER_AFTER_MS = 4 * DAY_MS;
const OTHER_MIN = 3000;
// Отчёт о выдаче присылают позже самой выдачи — до двух недель
const LATE_REPORT_MS = 14 * DAY_MS;
// Залог возвращают после аренды — не позже двух месяцев
const HELD_MS = 60 * DAY_MS;

// Запросы — при первом обращении: модуль в кольце импортов с finance.js
let Q = null;
const q = () => Q || (Q = {
  reports: db.raw.prepare(`SELECT w.id, w.ts, w.kind, w.author, w.author_name, w.text, w.data, f.status AS fin_status, f.result AS fin_result
    FROM wa_messages w LEFT JOIN fin_ai f ON f.message_id = w.id
    WHERE w.kind IN (${MONEY_KINDS.map(() => '?').join(',')}) AND w.status != 'ignored' AND w.ts >= ? AND instr(COALESCE(w.text, ''), '[portal ') = 0
    ORDER BY w.ts`),
  moves: db.raw.prepare('SELECT id, at, dir, kind, category, amount, currency, thb, method, plate, party, note, by_name, by_email FROM cash_moves WHERE deleted_at IS NULL AND at >= ? ORDER BY at, id'),
  // Расходы сотрудников наличными (не деньги владельца) и передача денег владельцу, о которой написали в группе
  expenses: db.raw.prepare("SELECT id, created_at, date, thb, category, vendor, note, plate, by_name, by_email FROM expenses WHERE deleted_at IS NULL AND method = 'cash' AND COALESCE(owner_money, 0) = 0 AND created_at >= ? ORDER BY created_at"),
  handovers: db.raw.prepare("SELECT message_id, ts, author, result FROM fin_ai WHERE status = 'done' AND ts >= ? AND instr(result, '\"handover\"') > 0 ORDER BY ts"),
  asks: db.raw.prepare('SELECT data FROM cash_asks ORDER BY id'),
  waName: db.raw.prepare("SELECT author_name FROM wa_messages WHERE author IN (?, ?) AND author_name IS NOT NULL AND author_name != '' ORDER BY ts DESC LIMIT 1"),
  days: db.raw.prepare('SELECT day, data FROM fin_daily ORDER BY day')
});

const low = (s) => String(s || '').trim().toLowerCase();
const letters = (s) => /\p{L}/u.test(s || '');
const plateNum = (p) => String(p || '').replace(/\D/g, '');
export const dayIso = (ms) => new Date(ms + TZ_MS).toISOString().slice(0, 10);
const dayStart = (day) => Date.parse(`${day}T00:00:00+07:00`);
// Курс в отчёте и у бухгалтера разный: остаток до 5 % (не меньше 300 ฿) — это не несданные деньги
const tolerance = (thb) => Math.max(300, thb * 0.05);

/**
 * С какого момента считаем: настройка, иначе — первый день, который бухгалтер вела в портале
 * (отчёт дня собран из её операций); нет такого — null (сверять не с чем, считаем всё).
 */
export function cashSince() {
  const own = db.getSetting(SINCE_KEY);
  if (own && !Number.isNaN(Date.parse(own))) return new Date(own).toISOString();
  for (const r of q().days.all()) {
    let d;
    try { d = JSON.parse(r.data || '{}'); } catch { continue; }
    if (d.auto) return new Date(dayStart(r.day)).toISOString();
  }
  return null;
}

/* ------------------------------------------------------------ Кто есть кто */

/**
 * Кто назван в отчёте или записи: { type: 'staff'|'owner'|'office', name, id?, phone? }.
 * Номер и внутренний номер WhatsApp — в имя из «Доступов»; нет там — имя из WhatsApp, иначе «+66 …1234».
 */
export function resolver() {
  const list = allStaff();
  const lids = lidPhones();
  const byPhone = new Map();
  const byEmail = new Map();
  for (const s of list) {
    // Действующая запись важнее уволенной с тем же номером
    for (const p of s.phones) if (!byPhone.has(p) || s.active) byPhone.set(p, s);
    if (s.email) byEmail.set(low(s.email), s);
    for (const x of s.logins || []) if (x.email) byEmail.set(low(x.email), s);
  }
  const named = list.filter((s) => letters(s.name));
  const view = (s) => ({ type: isOwnerName(s.name) && s.roleId === 'owner' ? 'owner' : 'staff', name: s.name, id: s.id, role: s.roleId, phone: s.phones[0] || null });
  const fromPhone = (raw) => {
    const n = digits(raw);
    const phone = digits(lids[n] || lids[`lid:${n}`] || n);
    const s = byPhone.get(phone);
    if (s && letters(s.name)) return view(s);
    const wa = q().waName.get(phone, `lid:${n}`)?.author_name;
    if (isOwnerName(wa)) return { type: 'owner', name: wa };
    return { type: 'staff', name: letters(wa) ? wa : `+${phone.slice(0, 2)} …${phone.slice(-4)}`, id: s?.id, phone };
  };
  const fromName = (raw) => {
    const n = low(raw).replace(/^[@~\s]+/, '');
    if (!n) return null;
    if (/^\+?[\d\s-]{8,}$/.test(n)) return fromPhone(n);
    if (/^(office|офис|safe|сейф|касса|cash ?desk|accounting)$/.test(n) || /company|компани/.test(n)) return { type: 'office', name: null };
    const exact = named.find((s) => low(s.name) === n);
    if (exact) return view(exact);
    if (isOwnerName(n)) return { type: 'owner', name: raw };
    const word = n.split(/\s+/)[0];
    const first = named.filter((s) => s.active && low(s.name).split(/\s+/)[0] === word);
    return first.length ? view(first[0]) : { type: 'staff', name: String(raw).trim() };
  };
  const ofEmail = (email, name) => (byEmail.get(low(email)) ? view(byEmail.get(low(email))) : fromName(name || email));
  return { fromPhone, fromName, ofEmail };
}

/** Кто ведёт кассу: роль «Финансист» (и уволенные — их записи остались) */
const isDesk = (who) => who?.role === 'finance';

/* ------------------------------------------------------------ Получения из отчётов */

const parse = (s) => { try { return JSON.parse(s || '{}'); } catch { return {}; } };
const IN_OFFICE = /(received|получен|cash|налич)[^\n]{0,60}\b(?:in|at) (?:the )?office\b|(получен|налич)[^\n]{0,60}в офисе/i;
const BY_PERSON = /\bby\s+@/i;
const CASH_WORD = /\bcash\b|налич|เงินสด/i;
const CARD = /\bcard\b|карт[аыуе]/i;
// Кто пишет отчёты за других: автор — ещё не тот, кто принял деньги
const WRITERS = new Set(['manager', 'admin', 'owner', 'finance']);
// «received … in cash», «in cash by @…» — деньги точно взяли наличными
const TOOK_CASH = /received[^\n]{0,60}\bcash\b|\bcash\b[^\n]{0,30}\bby\s+@|получен[^\n]{0,60}налич/i;
// Выдача, замена, приёмка — встреча с клиентом; бронь, продление и оплата без слова «cash» — перевод
const FACE_KINDS = new Set(['issue', 'changed', 'return']);
// Рубли и USDT без слова «cash» — перевод
const REMOTE_CUR = /\b(rub|usdt)\b|₽|руб/i;

/** Принятое наличными по чтению ИИ (клиент → сотрудник) — когда правило не нашло сумму («Received" 18,000 thb») */
function aiCash(row, rates) {
  if (!TOOK_CASH.test(row.text || '')) return 0;
  const r = parse(row.fin_result);
  let thb = 0;
  for (const m of r.relevant ? r.moves || [] : []) {
    if (m.from !== 'client' || !['staff', 'op', 'dep'].includes(m.to) || m.method === 'transfer' || m.method === 'card') continue;
    const cur = String(m.currency || 'THB').toUpperCase();
    const rate = cur === 'THB' ? 1 : Number(rates[cur]) || 0;
    thb += (Number(String(m.amount || '').replace(/[^\d.]/g, '')) || 0) * rate;
  }
  return thb;
}

/**
 * Наличные по отчёту: { thb — принято, dep — из них залог, out — выдано клиенту, office — сразу в кассу } или null.
 * «To pick up / To change» — задание курьеру: сколько взять и вернуть, а не сколько взяли.
 */
export function reportCash(row, m, rates = {}) {
  if (row.kind === 'pickup_task') return null;
  const text = row.text || '';
  let thb = m.cashIn || 0;
  if (!thb && m.moneyIn > 0 && !m.transferLike && FACE_KINDS.has(row.kind) && !CASH_WORD.test(text) && !CARD.test(text)
    && !REMOTE_CUR.test((m.inCash || []).map((c) => c.currency).join(' '))) thb = m.moneyIn;
  if (!thb && !m.prepayRepeatOf) thb = aiCash(row, rates);
  let out = m.outCash ? m.moneyOut : 0;
  // Приёмка: «Received 19,500 · To refund 15,000» — вернули из этих же денег
  if (row.kind === 'return' && !out && m.toReturn > 0 && !m.transferLike) out = m.toReturn;
  if (thb <= 0 && out <= 0) return null;
  // Сначала — аренда с услугами, остальное — залог
  const k = m.keys || {};
  const deposit = m.deposit || k.deposit_received || 0;
  // Часть перевели, часть отдали наличными — перевод идёт в счёт аренды
  const moved = m.inHand ? Math.max(0, m.moneyIn - (k.booking_received || 0) - thb) : 0;
  const charge = Math.max(0, (m.revenue || 0) + (m.ahead || 0) - (k.booking_received || 0) - moved);
  const dep = row.kind === 'return' ? 0 : Math.max(0, Math.min(deposit, thb - charge));
  return { thb: Math.round(thb), dep: Math.round(dep), out: Math.round(out), office: IN_OFFICE.test(text) && !BY_PERSON.test(text) };
}

/* ------------------------------------------------------------ Сопоставление */

/** Записать, что запись бухгалтера e подтвердила x ฿ получения r */
function confirm(r, e, x, how) {
  r.conf.push({ entryId: e.id, thb: Math.round(x), at: Math.max(r.at, e.at), how, dep: e.category === 'deposit' });
  r.left -= x;
  e.left -= x;
  if (r.left <= 1) r.left = 0;
  if (e.left <= 1) e.left = 0;
}

/**
 * Получения (или выдачи) и записи бухгалтера: 1) уже склеенные («те же деньги»), 2) та же машина рядом
 * по времени, 3) та же сумма на другой машине (перепутали номер) — если у записи нет своего отчёта.
 */
function match(rows, entries, twins) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const e of entries) {
    const t = twins?.get(e.id);
    const r = t && byId.get(String(t.groupId));
    if (!r || r.left <= 0) continue;
    confirm(r, e, Math.min(e.left, r.left), 'twin');
    // Одни деньги, курс разный: мелкий остаток — не отдельные деньги. Крупный (бухгалтер внесла всю
    // аренду одной записью, а в отчётах она двумя частями) — следующим отчётам этой машины
    if (e.left <= tolerance(e.thb)) e.left = 0;
  }
  const pairs = [];
  for (const r of rows) {
    for (const e of entries) {
      if (!e.plate || !r.plates.includes(e.plate)) continue;
      const dt = e.at - r.at;
      if (e.at < r.start - BEFORE_MS || dt > AFTER_MS) continue;
      const same = Math.abs(e.thb - r.thb) <= tolerance(r.thb) * 0.4 ? 0 : 1;
      // Предоплата брони — одна запись на ту же сумму; оплата аренды, внесённая позже, её не закрывает
      if (r.kind === 'booking' && Math.abs(e.thb - r.thb) > tolerance(r.thb)) continue;
      pairs.push({ r, e, dt: Math.abs(dt), day: Math.floor(Math.abs(dt) / DAY_MS), same });
    }
  }
  pairs.sort((a, b) => a.day - b.day || a.same - b.same || a.dt - b.dt);
  for (const { r, e } of pairs) {
    if (r.left <= 0 || e.left <= 0) continue;
    confirm(r, e, Math.min(e.left, r.left), 'plate');
    if (e.left <= tolerance(e.thb)) e.left = 0;
  }
  // Записи без своего отчёта: по одной и все за день по одной машине (перепутали или не указали номер)
  const free = entries.filter((e) => e.left > 0 && e.left >= e.thb * 0.95);
  const groups = new Map();
  for (const e of free) {
    const key = `${e.plate}|${dayIso(e.at)}`;
    (groups.get(key) || groups.set(key, []).get(key)).push(e);
  }
  const sets = [...groups.values()].filter((g) => g.length > 1).concat(free.map((e) => [e]));
  const fits = [];
  for (const r of rows) {
    if (r.left <= tolerance(r.thb) || r.left < OTHER_MIN) continue;
    for (const g of sets) {
      const sum = g.reduce((x, e) => x + e.left, 0);
      if (Math.abs(sum - r.left) > r.left * 0.01) continue;
      if (g.some((e) => e.at < r.start - BEFORE_MS || e.at - r.at > OTHER_AFTER_MS)) continue;
      // Залог — только к отчёту, где принят такой залог; аренда и предоплата — не к залогу
      const dep = g.reduce((x, e) => x + (e.category === 'deposit' ? e.left : 0), 0);
      if (dep > r.dep * 1.02 + 1 || (dep === 0 && r.dep >= r.left * 0.98)) continue;
      // Круглая сумма («5 000») встречается часто: на чужой машине верим только неокруглённой
      if (g.length === 1 && g[0].plate && sum % 500 === 0) continue;
      fits.push({ r, g, ids: g.map((e) => e.id) });
    }
  }
  for (const f of fits) {
    // Подходит ровно одна пара — она и есть; две одинаковых — гадать не будем
    if (fits.some((x) => x !== f && (x.r === f.r || x.ids.some((id) => f.ids.includes(id))) && !(x.r === f.r && x.ids.every((id) => f.ids.includes(id))))) continue;
    if (f.r.left <= 0) continue;
    for (const e of f.g) if (f.r.left > 0 && e.left > 0) confirm(f.r, e, Math.min(e.left, f.r.left), 'sum');
    f.r.left = 0;
  }
  for (const r of rows) if (r.conf.length && r.left <= tolerance(r.thb)) r.left = 0;
}

/* ------------------------------------------------------------ Сборка */

let cache = null;
const CACHE_MS = 20000;
/** Сбросить запомненное (после «не учитывать», правки денег) */
export function invalidateCash() { cache = null; }

/**
 * Всё о наличных с cashSince(): { since, receipts, payouts, desk, skipped }.
 *   receipts — [{ id, src: 'group'|'portal', at, ts, who, named, author, thb, dep, plates, model, left, conf, office }]
 *   payouts — выдано клиентам наличными: те же поля (left — бухгалтер эту выдачу не внесла)
 *   desk — записи кассы бухгалтера: [{ id, dir, at, thb, plate, category, receiptThb }]
 *   skipped — Map(id сообщения → 'plan' | 'repeat')
 */
export function cashBook(anyRates, fromIso) {
  // На руках — деньги, которые лежат сейчас: получил и сдал 500 $ считаем одной меркой, сегодняшним курсом
  const rates = { ...anyRates };
  const key = `${fromIso}|${JSON.stringify(rates)}`;
  if (cache && cache.key === key && Date.now() - cache.at < CACHE_MS) return cache.data;
  const data = build(rates, fromIso);
  cache = { key, at: Date.now(), data };
  return data;
}

function build(rates, fromIso) {
  const who = resolver();
  const answers = askedItems();
  const raw = q().reports.all(...MONEY_KINDS, fromIso);
  const kept = new Set(withoutRepeats(raw).map((r) => r.id));
  const receipts = [];
  const payouts = [];
  const skipped = new Map();
  for (const row of raw) {
    if (row.fin_status === 'ignored') continue;
    if (row.kind === 'pickup_task') { skipped.set(row.id, 'plan'); continue; }
    if (!kept.has(row.id)) { skipped.set(row.id, 'repeat'); continue; }
    let m;
    try { m = moneyOf(row, rates); } catch { continue; }
    const c = reportCash(row, m, rates);
    if (!c) { if (m.debt > 0 || m.toReceive > 0 || m.left > 0) skipped.set(row.id, 'plan'); continue; }
    const author = who.fromPhone(row.author);
    const named = m.handBy || m.receiver ? who.fromName(m.handBy || m.receiver) : null;
    // Кто взял деньги, ответили в группе (cashAsk.js) — это точнее отчёта
    const told = answers.get(String(row.id))?.holder;
    // Не указано, кто принял: отчёты за всех пишет менеджер — на него чужие деньги не вешаем
    const holder = told ? who.fromName(told) : c.office ? { type: 'office', name: null } : named || (WRITERS.has(author.role) ? { type: 'unknown', name: null } : author);
    const at = Date.parse(row.ts);
    // Отчёт прислали позже выдачи (аренда с 19.12, отчёт 23.12): бухгалтер могла внести деньги раньше отчёта
    const from = m.from ? dayStart(m.from) : at;
    const start = from < at && at - from <= LATE_REPORT_MS ? from : at;
    // Номера машин: при замене бухгалтер иногда пишет прежнюю
    const plates = [...new Set((parse(row.data).plates || []).filter((p) => p.role !== 'mention').map((p) => plateNum(p.plate)).filter(Boolean))];
    const base = { id: String(row.id), src: 'group', at, start, ts: row.ts, kind: row.kind, who: holder, named: Boolean(told || named) || c.office, author,
      rent: m.keys?.rent || 0, plates, plate: m.plates[0]?.plate || plates[0] || null, cur: (m.inHand || m.inCash || []).filter((c) => c.currency && c.currency !== 'THB' && c.amount > 0).map((c) => ({ currency: c.currency, amount: c.amount })), model: m.plates[0]?.model || '', text: row.text || '' };
    if (c.thb > 0) receipts.push({ ...base, conf: [], thb: c.thb, dep: c.dep, left: c.thb });
    if (c.out > 0) payouts.push({ ...base, conf: [], thb: c.out, dep: c.out, left: c.out });
  }

  const { byPortal, issueByDesk } = twinMap();
  const desk = [];
  for (const m of q().moves.all(fromIso)) {
    const person = who.ofEmail(m.by_email, m.by_name);
    const thb = Math.round(m.thb || 0);
    if (thb <= 0) continue;
    const cash = m.method === 'cash' || !m.method;
    const at = Date.parse(m.at);
    if (isDesk(person)) {
      desk.push({ id: m.id, dir: m.dir, at, ts: m.at, thb, left: thb, cash, plate: plateNum(m.plate) || null, category: m.category, kind: m.kind, party: m.party, note: m.note || '' });
      continue;
    }
    if (!cash) continue;
    // Сотрудник внёс приход в портал сам: деньги у него — если тех же денег нет в отчёте группы
    const row = { id: `pm${m.id}`, src: 'portal', at, start: at, ts: m.at, kind: m.kind, who: person, named: true, author: person, plates: [plateNum(m.plate)].filter(Boolean),
      plate: m.plate || null, model: '', text: m.note || '', thb, dep: m.category === 'deposit' ? thb : 0, left: thb, conf: [] };
    if (m.dir === 'in') { if (!byPortal.has(m.id) && !sameReport(row, receipts)) receipts.push(row); }
    else if (['deposit_refund', 'booking_refund'].includes(m.kind) && !sameReport(row, payouts)) payouts.push(row);
  }
  // Слова сотрудников: «принял 12 500 от клиента 744», «взял из кассы 2 000» — если отчёта о тех же деньгах нет
  const words = cashHooks.words(fromIso).filter((w) => w.state !== 'off' && w.thb > 0);
  const byWord = (w, name, thb) => ({ id: `ap${w.id}`, src: 'word', at: w.at, start: w.at, ts: w.ts, kind: w.kind === 'got' ? 'payment' : 'handover', who: who.fromName(name), named: true, author: who.fromName(name), rent: 0,
    plates: [plateNum(w.data?.plate)].filter(Boolean), plate: w.data?.plate || null, model: '', text: w.note || '', thb, dep: w.data?.dep ? thb : 0, left: thb, conf: [] });
  const twinned = new Set();
  for (const w of words.filter((x) => x.kind === 'got' && x.to)) {
    const row = byWord(w, w.to, w.thb);
    const same = !w.data?.source && receipts.find((r) => !twinned.has(r.id) && Math.abs(r.at - row.at) <= DAY_MS && Math.abs(r.thb - row.thb) <= tolerance(row.thb)
      && (row.plates.length ? r.plates.some((p) => row.plates.includes(p)) : low(r.who.name) === low(row.who.name)));
    if (same) twinned.add(same.id); else if (!w.data?.source && row.plates.length && sameReport(row, receipts)) continue; else receipts.push(row);
  }
  receipts.sort((a, b) => a.at - b.at);
  payouts.sort((a, b) => a.at - b.at);
  // Выдачу, бронь или продление оформили в портале, бухгалтер внесла те же деньги — уже сопоставлено (issueTwins)
  match(receipts, desk.filter((e) => e.dir === 'in'), new Map([...byPortal, ...issueByDesk]));
  match(payouts, desk.filter((e) => e.dir === 'out' && (e.category === 'deposit' || ['deposit_refund', 'booking_refund'].includes(e.kind))), null);
  // Предоплата вошла в сумму выдачи («Received 910 usd» — вся аренда вместе с ней): это те же деньги
  for (const r of receipts) {
    if (r.kind !== 'booking' || r.left <= 0 || !(r.rent > 0)) continue;
    const x = receipts.find((y) => y.kind === 'issue' && y.at > r.at && y.at - r.at <= HELD_MS && y.plates.some((p) => r.plates.includes(p)) && y.thb - y.dep >= r.rent * 0.98);
    if (x) { r.conf.push({ entryId: null, thb: Math.round(r.left), at: x.at, how: 'included', dep: false }); r.left = 0; }
  }
  // Касса вернула залог больше, чем записала, — значит, весь залог был у неё (записали 400 $ вместо 500 $)
  const outs = desk.filter((e) => e.dir === 'out' && e.category === 'deposit' && e.plate);
  for (const r of receipts) {
    if (r.left <= 0 || r.dep <= 0 || r.left > r.dep) continue;
    const taken = r.conf.filter((c) => c.dep).reduce((s, c) => s + c.thb, 0);
    const paid = outs.filter((e) => r.plates.includes(e.plate) && e.at >= r.at && e.at - r.at <= HELD_MS);
    if (taken + paid.length === 0 || paid.reduce((s, e) => s + e.thb, 0) < (taken + r.left) * 0.95) continue;
    r.conf.push({ entryId: paid[0].id, thb: Math.round(r.left), at: paid[0].at, how: 'refund', dep: true });
    r.left = 0;
  }
  // Залоги клиентам возвращает касса. Возврат, которого у бухгалтера нет, — из денег того же отчёта
  // («Received 19,500 · To refund 15,000»): на руках осталась разница
  for (const p of payouts) {
    const r = p.left > 0 && receipts.find((x) => x.id === p.id);
    if (!r || r.left <= 0) continue;
    const x = Math.min(r.left, p.left);
    r.left -= x;
    r.back = (r.back || 0) + x;
    p.left -= x;
  }
  // Сотрудник заплатил за компанию наличными или отдал деньги владельцу — из самых старых своих денег.
  // «Сдал бухгалтеру» словами долг не закрывает: ждём её запись (cashAsk.js спросит)
  const spend = (name, thb, at, how) => {
    let rest = thb;
    for (const r of receipts) {
      if (rest <= 0) break;
      if (r.left <= 0 || r.at > at || r.who.type !== 'staff' || low(r.who.name) !== low(name)) continue;
      const x = Math.min(rest, r.left);
      r.conf.push({ entryId: null, thb: Math.round(x), at, how, dep: false });
      r.left -= x; rest -= x;
    }
  };
  // Каждая трата, передача и поправка — событие по времени: отданное Джеки он тратит уже из своих
  const events = [];
  for (const e of q().expenses.all(fromIso)) {
    const p = who.ofEmail(e.by_email, e.by_name);
    // Сдачу клиенту в записи прихода уже вычли — второй раз с рук не снимаем
    if (p?.type === 'staff' && !isDesk(p) && changeOfExpense(e) !== 'net') events.push({ at: Date.parse(e.created_at), run: (at) => spend(p.name, Math.round(e.thb || 0), at, 'expense') });
  }
  const worded = new Set(words.concat(cashHooks.words(fromIso).filter((w) => w.state === 'off')).filter((w) => w.kind === 'handover').map((w) => w.message));
  for (const h of q().handovers.all(fromIso)) {
    // Передачу уже разобрал модуль «Расходы и касса» — ниже
    if (worded.has(h.message_id)) continue;
    for (const m of parse(h.result).moves || []) {
      if (m.purpose !== 'handover' || m.from !== 'staff' || m.to !== 'owner') continue;
      const p = m.fromName ? who.fromName(m.fromName) : who.fromPhone(h.author);
      const cur = String(m.currency || 'THB').toUpperCase();
      const thb = (Number(String(m.amount || '').replace(/[^\d.]/g, '')) || 0) * (cur === 'THB' ? 1 : Number(rates[cur]) || 0);
      if (p?.type === 'staff' && !isDesk(p) && thb > 0) events.push({ at: Date.parse(h.ts), run: (at) => spend(p.name, thb, at, 'handover') });
    }
  }
  for (const w of words.filter((x) => x.kind === 'handover' || x.kind === 'fix')) {
    events.push({ at: w.at, run: (at) => {
      let thb = w.thb;
      // «Сдал в кассу», а бухгалтер эти деньги уже внесла: второй раз не снимаем
      if (w.from && ['op', 'dep', 'bank'].includes(w.data?.to)) {
        for (const r of receipts) for (const c of r.conf) if (thb > 0 && c.entryId && !c.said && low(r.who.name) === low(w.from) && Math.abs(c.at - at) <= 3 * DAY_MS) { c.said = true; thb -= c.thb; }
        if (thb <= tolerance(w.thb)) return;
      }
      if (w.from) spend(w.from, thb, at, w.kind);
      if (w.to && w.data?.to !== 'owner') { receipts.push(byWord(w, w.to, w.thb)); receipts.sort((a, b) => a.at - b.at); }
    } });
  }
  // Без слов порядок прежний: сначала расходы, потом передачи владельцу
  if (words.length) events.sort((a, b) => a.at - b.at);
  for (const e of events) e.run(e.at);
  return { since: fromIso, receipts, payouts, desk, skipped };
}

/** Тот же приход уже есть отчётом группы: та же машина, ±1 день, сумма отчёта не меньше */
const sameReport = (row, list) => list.some((r) => r.src === 'group' && r.plates.some((p) => row.plates.includes(p)) && Math.abs(r.at - row.at) <= DAY_MS && r.thb >= row.thb * 0.95);

/* ------------------------------------------------------------ Что ответили в группе */

/**
 * По каждому получению — что ответили на вопросы cashAsk.js: Map(id → { state, at, by, holder, askedAt, acc, accAskedAt }).
 *   state — 'given' (сдал) | 'with_me' (ещё у меня) | 'not_received' (не получал); holder — у кого деньги на самом деле
 *   acc — ответ бухгалтера: 'yes' (получила, внесёт) | 'no' (не получала)
 */
function askedItems() {
  const map = new Map();
  for (const r of q().asks.all()) {
    const d = parse(r.data);
    for (const x of d.items || []) {
      const id = String(x.id);
      const v = map.get(id) || map.set(id, { state: null, at: null, by: null, holder: null, askedAt: null, acc: null, accAskedAt: null }).get(id);
      if (d.fin) { v.accAskedAt = d.sentAt || v.accAskedAt; v.acc = x.a || v.acc; continue; }
      v.askedAt = d.sentAt || v.askedAt;
      // Деньги у другого — ответ прежнего к нему не относится
      if (x.holder) Object.assign(v, { holder: x.holder, state: null, acc: null, accAskedAt: null });
      if (x.a) Object.assign(v, { state: x.a, at: x.aAt || null, by: x.by || null });
    }
  }
  return map;
}

/* ------------------------------------------------------------ Итог: у кого сколько */

export const UNKNOWN_HOLDER = 'не указано, кто принял';
export const OFFICE_HOLDER = 'в офисе, бухгалтер не внесла';
const inOffice = (who) => who.type === 'office' || isDesk(who);
const nameOf = (who) => (inOffice(who) ? OFFICE_HOLDER : who.type === 'staff' ? who.name : UNKNOWN_HOLDER);

/** Сколько из получения ещё не внесено на момент until: { left, dep } */
function leftAt(r, until) {
  let left = r.left;
  let conf = r.conf;
  if (until) {
    conf = r.conf.filter((c) => c.at < until);
    if (conf.length !== r.conf.length) {
      left = r.thb - (r.back || 0) - conf.reduce((s, c) => s + c.thb, 0);
      if (conf.length && left <= tolerance(r.thb)) left = 0;
    }
  }
  left = Math.max(0, Math.round(left));
  const depDone = conf.filter((c) => c.dep).reduce((s, c) => s + c.thb, 0) + (r.back || 0);
  return { left, dep: Math.min(left, Math.max(0, Math.round(r.dep - depDone))) };
}

/**
 * Не сдано на момент until (мс; без него — сейчас): { since, items, staff, people, total } или null, если бухгалтер
 * отчёт в портале ещё не ведёт.
 *   items — [{ id, src, at, day, name, who, thb, left, dep, plate, model, kind, author, said }], старые первыми
 *   staff — [{ name, op, dep, thb, last }] — у кого деньги есть; people — все, кто принимал наличные
 */
export function cashOnHand(rates, until = null) {
  const since = cashSince();
  if (!since) return null;
  const book = cashBook(rates, since);
  const answers = askedItems();
  const items = [];
  const people = new Map();
  for (const r of book.receipts) {
    if (until && r.at >= until) continue;
    // Деньги у владельца или у агента (расчёт с агентом — отдельно) — не «на руках у сотрудников»
    if (r.who.type === 'owner' || ['owner', 'agent', 'investor'].includes(r.who.role)) continue;
    const { left, dep } = leftAt(r, until);
    const name = nameOf(r.who);
    const p = people.get(name) || people.set(name, { name, op: 0, dep: 0, thb: 0, last: null }).get(name);
    p.op += left - dep; p.dep += dep; p.thb += left; p.last = r.ts;
    if (!left) continue;
    const said = answers.get(r.id) || null;
    items.push({ id: r.id, src: r.src, at: r.ts, day: dayIso(r.at), name, who: r.who, thb: r.thb, left, dep, cur: left >= r.thb ? r.cur || [] : [], plate: r.plate, model: r.model, kind: r.kind,
      author: r.author?.name || null, authorWho: r.author, said: said && (said.state || said.askedAt || said.accAskedAt) ? said : null });
  }
  const all = [...people.values()].sort((a, b) => b.thb - a.thb);
  return { since, items, staff: all.filter((p) => p.thb > 0), people: all, total: items.reduce((s, x) => s + x.left, 0) };
}

/** Для экрана: без служебных полей (телефоны сотрудников наружу не отдаём) */
export const itemView = ({ who, authorWho, ...x }) => ({ ...x, type: inOffice(who) ? 'office' : who.type });

/** Деньги лежат в офисе (а не у сотрудника) */
export const heldInOffice = (item) => inOffice(item.who);

/** Есть ли записи бухгалтера с момента fromMs (она уже работала с кассой после отчёта) */
export function deskActiveSince(rates, fromMs) {
  const since = cashSince();
  return Boolean(since) && cashBook(rates, since).desk.some((e) => e.at >= fromMs);
}
