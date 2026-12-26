/**
 * «Кому перевели?» — вопрос автору отчёта в рабочей группе (учёт счетов, решение владельца 25.12).
 *
 * В отчёте есть перевод («Received: 5 000 rub transferred»), а кому — не написано: без этого деньги не попадут ни на один
 * счёт. Бот спрашивает автора с отметкой @: до трёх переводов в одном сообщении, одно напоминание на следующий день.
 *   • «Alexey» / «company account» — перевод встаёт на счёт (accountMarks.js);
 *   • имя сотрудника — получил он: на счета не ставим, в «🏦 Счета» видно, у кого деньги.
 * Рубли не спрашиваем: их всегда получает Алексей (решение 26.12, accountOf в moneyWays.js); заданные раньше вопросы
 * о рублях закрываются сами, без сообщений. После трёх одинаковых ответов об USDT дальше тоже не спрашиваем.
 * Пишем только в рабочее время и в общий с вопросами Аналитика перерыв группы. Клиентам модуль не пишет.
 */
import * as db from './db.js';
import { DAY_MS, digits } from './util.js';
import { activeStaff } from './access.js';
import { listVehicles } from './fleetStore.js';
import { resolver } from './cashOnHand.js';
import { personIn } from './cashAsk.js';
import { tagOf } from './analystAsk.js';
import { managerTag } from './analystWsRent.js';
import { accountRows } from './accounts.js';
import { alexeyKey, setMark } from './accountMarks.js';
import { nameOf } from './moneyWays.js';

const LOOK_DAYS = 7;
const MIN_THB = 1000;
const QUIET_MS = 30 * 60000;   // отчёт могут поправить сразу
const MAX_ITEMS = 3;
const PING_HOUR = 12;
const GIVE_UP_MS = 4 * DAY_MS;

let Q = null;
const q = () => Q || (Q = {
  add: db.raw.prepare("INSERT INTO account_asks (at, state, data) VALUES (?, 'asked', ?)"),
  drop: db.raw.prepare('DELETE FROM account_asks WHERE id = ?'),
  save: db.raw.prepare('UPDATE account_asks SET state = ?, data = ? WHERE id = ?'),
  open: db.raw.prepare("SELECT id, at, state, data FROM account_asks WHERE state = 'asked' ORDER BY id"),
  all: db.raw.prepare('SELECT id, at, state, data FROM account_asks ORDER BY id'),
  author: db.raw.prepare('SELECT author FROM wa_messages WHERE id = ?'),
  replies: db.raw.prepare(`SELECT id, ts, author, author_name, text FROM wa_messages
    WHERE quoted_id IN (SELECT value FROM json_each(?)) AND ts > ? AND instr(COALESCE(text, ''), '[portal ') = 0 ORDER BY ts`)
});

const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const iso = (ms) => new Date(ms).toISOString();
const dayIso = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
const dm = (day) => `${day.slice(8, 10)}.${day.slice(5, 7)}`;
const num = (n) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(n);
const MARK = (id) => `[portal #acc${id}]`;
const sigOf = (x) => `${(x.plates || []).join('+')}|${x.cur}|${Math.round(x.amount)}`;
const WHAT = { booking: 'booking', issue: 'rent', return: 'return', changed: 'vehicle change', extension: 'extension', payment: 'payment' };

export function askText(d, id) {
  const one = d.items.length === 1;
  return [`🏦 ${d.tag ? `@${d.tag.at} ` : ''}The report${one ? '' : 's'} do${one ? 'es' : ''} not say who received ${one ? 'this transfer' : 'these transfers'}:`,
    ...d.items.map((x) => `${x.n}. ${x.what} · ${dm(x.day)} — ${x.sum}`),
    `Reply «${one ? '' : '1 '}Alexey» or «${one ? '' : '1 '}company account». If it was someone else, write the name.`, MARK(id)].join('\n');
}
const pingText = (d, id) => `🔔 ${d.tag ? `@${d.tag.at} ` : ''}Reminder: who received ${d.items.filter((x) => !x.a && !x.gone).map((x) => `${x.n}. ${x.what}, ${x.sum}`).join('; ')}? «Alexey» or «company account».\n${MARK(id)}`;

const COMPANY = /company|compny|jet ?mobility|office account|компани|фирм/i;
const ALEXEY = /al[eiy]?x|алекс|л[её]ш|\bboss\b|босс|шеф/i;
const CASH = /\bcash\b|налич/i;
const ME = /(?:^|\W)(?:me|mine|myself|i did|to me)(?:\W|$)|(?<![а-яё])(?:я|мне|мо[йя])(?![а-яё])/i;

/** Одна часть ответа → { account, who? } | null */
function readPart(text, { author, staff }) {
  // «@66800000…» — упоминание приходит номером: подставить имя
  const t = String(text || '').replace(/@\D{0,3}(\d{8,})/g, (m, n) => nameOf(n, staff) || m).trim();
  if (!t) return null;
  if (COMPANY.test(t)) return { account: 'company' };
  if (ALEXEY.test(t)) return { account: 'alexey' };
  const p = personIn(t, staff) || (ME.test(t) ? staff.find((s) => s.name === author) || { name: author } : null);
  if (p) return p.roleId === 'owner' ? { account: 'alexey' } : { account: 'other', who: p.name };
  return CASH.test(t) ? { account: 'other', who: 'cash' } : null;
}

/** Ответ → Map(номер → { account, who? }): «1 Alexey, 2 company», «Alexey» — ко всем */
export function readAccountAnswer(text, d, author, staff = activeStaff()) {
  const out = new Map();
  const src = String(text || '');
  const open = d.items.filter((x) => !x.a && !x.gone);
  const marks = [...src.matchAll(/(?:^|[\n,;.&]|\band\b|\s)\s*#?(\d)\s*[.):\-–—]?\s*(?=[^\d\s])/gi)].filter((m) => Number(m[1]) >= 1 && Number(m[1]) <= d.items.length);
  if (d.items.length > 1 && marks.length) {
    marks.forEach((m, i) => { const r = readPart(src.slice(m.index + m[0].length, marks[i + 1]?.index ?? src.length), { author, staff }); if (r) out.set(Number(m[1]), r); });
    if (out.size) return out;
  }
  const r = readPart(src, { author, staff });
  if (r) for (const x of open) out.set(x.n, r);
  return out;
}

const markOf = (x, v, by) => setMark(x.key, v.account === 'alexey' ? alexeyKey(x.cur) : v.account, { who: v.who || null, currency: x.cur, by, how: 'group' });

/** Переводы без получателя, о которых ещё не спрашивали: [{ author, tag, items }] — старые первыми */
export function newAccountAsks(now = Date.now()) {
  const seen = new Map();
  for (const r of q().all.all()) for (const x of parse(r.data).items || []) seen.set(x.key, x);
  const answered = new Map([...seen.values()].filter((x) => x.a).map((x) => [x.sig, x]));
  const models = new Map(listVehicles().map((v) => [digits(v.plate), v.clientModel || `${v.brand} ${v.model}`.trim()]));
  const groups = new Map();
  const rows = accountRows(dayIso(now - LOOK_DAYS * DAY_MS), dayIso(now), now)
    .filter((r) => r.kind === 'in' && !r.account && !r.other && !r.portal && r.thb >= MIN_THB && now - r.at > QUIET_MS && !seen.has(r.id));
  for (const r of rows) {
    // Тот же отчёт прислали ещё раз — ответ уже есть
    const same = answered.get(sigOf(r));
    if (same) { markOf({ key: r.id, cur: r.cur }, same.a, same.by || null); continue; }
    const phone = q().author.get(r.opId)?.author || '';
    const g = groups.get(phone) || groups.set(phone, { tag: tagOf(phone) || managerTag(), items: [] }).get(phone);
    if (g.items.length >= MAX_ITEMS) continue;
    g.items.push({ key: r.id, sig: sigOf(r), n: g.items.length + 1, cur: r.cur, amount: r.amount, thb: r.thb, day: r.day,
      what: `${r.plates.map((p) => `${models.get(p) || ''} #${p}`.trim()).join(' + ') || 'no vehicle in the report'}, ${WHAT[r.what] || 'payment'}`, sum: `${num(r.amount)} ${r.cur}` });
  }
  return [...groups.values()].filter((g) => g.items.length);
}

/**
 * Обход: ответы, напоминание, новый вопрос. work — рабочая группа: { post(text, quoted, tag) → id | null, work, free }.
 * Возвращает, сколько сообщений отправлено (не больше одного за обход).
 */
export async function followAccounts(work, now = Date.now()) {
  if (!work) return 0;
  let sent = 0;
  const staff = activeStaff();
  const open = q().open.all();
  const who = open.length ? resolver() : null;
  const still = open.length ? new Set(accountRows(dayIso(now - (LOOK_DAYS + 5) * DAY_MS), dayIso(now), now).filter((r) => r.kind === 'in' && !r.account && !r.other).map((r) => r.id)) : null;
  for (const row of open) {
    const d = parse(row.data);
    for (const r of q().replies.all(JSON.stringify(d.sentIds || []), d.seenTs || d.sentAt)) {
      d.seenTs = r.ts;
      const author = who.fromPhone(r.author).name || r.author_name || null;
      const got = readAccountAnswer(r.text, d, author, staff);
      for (const [n, v] of got) { const x = d.items.find((i) => i.n === n); if (x) { x.a = v; x.by = author; markOf(x, v, author); } }
      if (!got.size && !d.hinted && String(r.text || '').trim()) {
        d.hinted = true;
        const id = await work.post(`🤔 Sorry, I didn't get it. Please write «${d.items.length > 1 ? '1 ' : ''}Alexey», «company account» or the name of the person.\n${MARK(row.id)}`, { id: r.id, text: String(r.text).slice(0, 300) }, null);
        if (id) d.sentIds = [...d.sentIds, String(id)];
      }
      console.log(`Account question #${row.id}: reply — understood ${got.size} of ${d.items.length}`);
    }
    // Владелец поставил счёт сам или отчёт поправили — спрашивать уже не о чем
    for (const x of d.items) if (!x.a && !still.has(x.key)) x.gone = true;
    const wait = d.items.some((x) => !x.a && !x.gone);
    if (!wait) { q().save.run('answered', JSON.stringify(d), row.id); continue; }
    if (now - Date.parse(d.sentAt) > GIVE_UP_MS) { q().save.run('expired', JSON.stringify(d), row.id); continue; }
    const pingAt = Date.parse(`${dayIso(Date.parse(d.sentAt) + DAY_MS)}T${PING_HOUR}:00:00+07:00`);
    if (!d.pinged && work.work && work.free && !sent && now >= pingAt) {
      const id = await work.post(pingText(d, row.id), { id: d.sentIds[0], fromMe: true, text: '' }, d.tag);
      if (id) { d.pinged = true; d.sentIds = [...d.sentIds, String(id)]; sent += 1; }
    }
    q().save.run('asked', JSON.stringify(d), row.id);
  }
  if (!sent && work.work && work.free) {
    const [d] = newAccountAsks(now);
    if (d) {
      const id = Number(q().add.run(iso(now), JSON.stringify(d)).lastInsertRowid);
      const waId = await work.post(askText(d, id), null, d.tag);
      if (!waId) q().drop.run(id);
      else {
        q().save.run('asked', JSON.stringify({ ...d, sentAt: iso(now), sentIds: [String(waId)] }), id);
        sent += 1;
        console.log(`Account question #${id}: ${d.items.length} transfer(s) without a recipient`);
      }
    }
  }
  return sent;
}
