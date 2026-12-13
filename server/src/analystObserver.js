/**
 * ============================================================================
 * 👁 Аналитик проверяет Наблюдателя (решение владельца 13.12)
 * ============================================================================
 * Наблюдатель — программа: читает рабочую группу WhatsApp и записывает каждое сообщение — вид операции,
 * госномер (при замене — «откуда / куда»), даты «с / по». Он может ошибиться: не та машина, не то событие.
 * 4 раза в день (11:00, 14:00, 17:00, 20:00 по Пхукету) ИИ Аналитика сверяет его записи с текстом сообщений
 * за последние 2 дня (только текст, фото заново не читает):
 *  - запись верна — отметка «верно»;
 *  - ошибка и ИИ уверен не ниже порога (90 %) — Аналитик исправляет запись сам: в журнале Аналитика
 *    «Почему так» и «Отменить»;
 *  - не уверен — вопрос владельцу и админу в «Ждут вас»: сообщение, запись Наблюдателя, как думает ИИ.
 * Запись, которую исправил человек, не трогает. Каждое проверенное сообщение — в analyst_obs_checks:
 * из этого точность Наблюдателя (карточка Наблюдателя в «Персонале», Кадровик, недельный отчёт).
 * ============================================================================
 */
import * as db from './db.js';
import { nowIso, DAY_MS } from './util.js';
import { HttpError } from './http.js';
import { aiAllowed } from './itSettings.js';
import { OPERATION_KINDS, setRecord } from './journal/journal.js';
import { activeStaff } from './access.js';
import { roleOf } from './roles.js';

export const OBS_RULES = { obs_fix: 90 };
/** Часы проверки по Пхукету */
export const OBS_SLOTS = [11, 14, 17, 20];
const BKK_MS = 7 * 3600000;
const WINDOW_MS = 2 * DAY_MS;
const BATCH = 20;
const MAX_RUN = 80;
const OK_AFTER_MS = 7 * DAY_MS;
const ANALYST = 'ai:analyst';
/** Ниже этой точности (из 10 и больше проверенных за неделю) — Кадровик ставит задачу админу */
export const OBS_LOW_PCT = 90;
const AI_KINDS = [...OPERATION_KINDS, 'note'];
const SWAP = new Set(['changed', 'change_task']);

let Q = null;
const q = () => Q || (Q = {
  // Сообщения за 2 дня, которые ещё не проверяли: без фото без подписи, отметок смены, повторов и исправленного людьми
  msgs: db.raw.prepare(`SELECT id, ts, author_name, text, kind, status, data, edited_by FROM wa_messages
    WHERE source = 'live' AND ts > ? AND ts <= ? AND repeat_of IS NULL AND kind NOT IN ('media', 'question', 'shift_start', 'shift_end')
      AND (edited_by IS NULL OR edited_by = ?) AND id NOT IN (SELECT message_id FROM analyst_obs_checks) ORDER BY ts LIMIT ?`),
  msg: db.raw.prepare('SELECT id, ts, author_name, text, kind, status, data, edited_by, edited_at FROM wa_messages WHERE id = ?'),
  addCheck: db.raw.prepare('INSERT OR IGNORE INTO analyst_obs_checks (message_id, at, ts, verdict, rec_status, conf) VALUES (?, ?, ?, ?, ?, ?)'),
  setCheck: db.raw.prepare('UPDATE analyst_obs_checks SET verdict = ? WHERE message_id = ?'),
  stats: db.raw.prepare('SELECT verdict, rec_status, COUNT(*) n FROM analyst_obs_checks WHERE ts > ? AND ts <= ? GROUP BY verdict, rec_status')
});

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const iso = (ms) => new Date(ms).toISOString();
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const maskPhones = (s) => String(s || '').replace(/\+?\d[\d\s-]{7,}\d/g, '[phone]');
const digits = (v) => (String(v || '').match(/\d{2,5}/) || [''])[0];
const isoDay = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);

/* ------------------------------------------------------------ Что проверять */

// Обычная переписка без госномера и без слов отчёта — не отчёт, ИИ её не показываем
const REPORT_WORDS = /\b(rent(ed)?|book(ing|ed)?|return(ed)?|accept(ed)?|deliver(y|ed)?|pick ?up|change[ds]?|extension|extend(ed)?|payment|paid|deposit|service|repair|swap)\b/i;
export const worthChecking = (row) => row.kind !== 'note'
  || (String(row.text || '').trim().length >= 12 && (/#\s?\d{2,5}\b/.test(row.text) || REPORT_WORDS.test(row.text)));

/** Запись Наблюдателя: вид, машины, даты */
export function recordOf(row) {
  const data = parse(row.data, {});
  const plates = data.plates || [];
  const f = data.fields || {};
  return {
    kind: row.kind, status: row.status,
    main: plates.filter((p) => p.role === 'main').map((p) => p.plate),
    from: plates.find((p) => p.role === 'from')?.plate || null,
    to: plates.find((p) => p.role === 'to')?.plate || null,
    model: plates.find((p) => p.model)?.model || f.model || null,
    dFrom: f.from || null, dTo: f.to || null
  };
}
const sigOf = (r) => JSON.stringify([r.kind, [...(r.main || [])].sort(), r.from || null, r.to || null, r.dFrom || null, r.dTo || null]);

/** Версия ИИ поверх записи: что отличается (вид, госномер, «откуда / куда», даты) */
export function aiFix(rec, a) {
  const kind = AI_KINDS.includes(a.kind) ? a.kind : rec.kind;
  const fix = { ...rec, main: [...rec.main], kind };
  const diff = [];
  if (kind !== rec.kind) diff.push('kind');
  if (SWAP.has(kind)) {
    const pf = digits(a.plateFrom);
    const pt = digits(a.plateTo);
    if (pf && pf !== rec.from) { fix.from = pf; diff.push('plateFrom'); }
    if (pt && pt !== rec.to) { fix.to = pt; diff.push('plateTo'); }
    if ((pf || pt) && fix.main.length) { fix.main = []; if (!diff.includes('plateFrom') && !diff.includes('plateTo')) diff.push('plate'); }
  } else {
    const p = digits(a.plate);
    if (p && !rec.main.includes(p)) { fix.main = [p]; diff.push('plate'); }
    // Была замена, стала другая операция: машина — та, что назвал ИИ (или «куда»)
    if (SWAP.has(rec.kind)) {
      if (!fix.main.length && (rec.to || rec.from)) fix.main = [rec.to || rec.from];
      fix.from = null;
      fix.to = null;
    }
  }
  for (const [k, v] of [['dFrom', a.from], ['dTo', a.to]]) {
    const d = isoDay(v);
    if (d && d !== rec[k]) { fix[k] = d; diff.push(k); }
  }
  return { fix, diff };
}

/** Данные сообщения по исправленной записи (суммы, пробег, заметки — как были) */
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
    ...old.filter((x) => x.role === 'mention' && !used.has(x.plate))
  ].filter(Boolean);
  const fields = { ...(data.fields || {}) };
  if (fix.dFrom) fields.from = fix.dFrom;
  if (fix.dTo) fields.to = fix.dTo;
  return { ...data, plates, fields };
}

/** Как Наблюдатель: операция без нужного госномера (или замена без «куда») — «не понял» */
export function statusOf(kind, plates, was) {
  if (was === 'ignored') return 'ignored';
  if (!OPERATION_KINDS.includes(kind)) return 'ok';
  const needsPlate = !['booking', 'payment', 'service'].includes(kind);
  const changeOk = !SWAP.has(kind) || plates.some((p) => p.role === 'to');
  return (needsPlate && !plates.some((p) => p.role !== 'mention')) || !changeOk ? 'review' : 'ok';
}

/* ------------------------------------------------------------ ИИ */

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['id', 'verdict', 'kind', 'plate', 'plateFrom', 'plateTo', 'from', 'to', 'confidence', 'why'],
        properties: {
          id: { type: 'string', description: 'Message id as given (M1, M2…)' },
          verdict: { type: 'string', enum: ['ok', 'fix', 'unclear'] },
          kind: { type: 'string', enum: AI_KINDS, description: 'The right kind of the message' },
          plate: { type: 'string', description: 'Main vehicle plate digits (2–5 digits after #) or empty' },
          plateFrom: { type: 'string', description: 'Only for changed / change_task: the old vehicle plate, else empty' },
          plateTo: { type: 'string', description: 'Only for changed / change_task: the new vehicle plate, else empty' },
          from: { type: 'string', description: 'Start date YYYY-MM-DD from the text, or empty' },
          to: { type: 'string', description: 'End / return date YYYY-MM-DD from the text, or empty' },
          confidence: { type: 'integer', description: 'How sure you are that your version is right, 0–100' },
          why: { type: 'string', description: 'One short sentence in Russian for the owner: what is wrong in the record and why' }
        }
      }
    }
  }
};

const SYSTEM = `You check the Observer — a program that reads the WhatsApp work group of a vehicle rental company in Phuket
(scooters, motorbikes, cars) and turns every message into a record: kind of operation, vehicle plate(s) and dates.
Staff write reports in English by templates; the first line is the kind:
- booking — «Booking …» (a new booking);
- issue — «Rented …» (the vehicle is handed to the client);
- return — «Accepted …» (the vehicle came back);
- pickup_task — «To pick up …»; change_task — «To change …» (tasks for couriers);
- changed — «Changed …» (vehicle swapped: plateFrom → plateTo); reschedule — «Change the date/time …»;
- extension — «Extension …»; payment — «Payment / Monthly payment / Extra payment …»;
- service — «Need service / Service …» (repair);
- note — ordinary chat, not an operation.
Plates are 2–5 digits after «#». Dates are in the text (From / To / Date / Return …).

For each message compare its text with the Observer's record:
- ok — the record is right (kind, plates and dates match the text);
- fix — the record is wrong: give the right kind, plate(s) and dates from the text;
- unclear — the text does not say enough to tell.
Rules: use ONLY the message text. Never invent plates or dates: if the text has no plate, plate is empty.
Judge only the kind, plates and the from/to dates — ignore sums, mileage, fuel, helmets and notes.
Dates as YYYY-MM-DD; the year is the year of the message time (December → January means the next year).
confidence — how sure you are that your version (kind + plates + dates) is right. «why» — one short sentence in Russian.`;

const recLine = (r) => [
  `kind=${r.kind}`, r.status === 'review' ? '(Observer did not understand it)' : '',
  r.main.length ? `plate=${r.main.map((p) => `#${p}`).join(', ')}` : 'plate=none',
  r.from || r.to ? `from_plate=${r.from ? `#${r.from}` : '?'} to_plate=${r.to ? `#${r.to}` : '?'}` : '',
  r.dFrom ? `from=${r.dFrom}` : '', r.dTo ? `to=${r.dTo}` : ''
].filter(Boolean).join(' ');

async function askAi(rows) {
  const { askStructured } = await import('./ai/claude.js');
  const text = rows.map((r, i) => [
    `M${i + 1} (${new Date(Date.parse(r.ts) + BKK_MS).toISOString().slice(0, 16).replace('T', ' ')} Phuket time)`,
    `Text: """${maskPhones(clip(r.text, 1500))}"""`,
    `Observer record: ${recLine(recordOf(r))}`
  ].join('\n')).join('\n\n');
  const { result } = await askStructured({ system: SYSTEM, content: [{ type: 'text', text }], schema: SCHEMA,
    purpose: 'analyst_observer', bot: 'analyst', effort: 'low', staff: null });
  return Array.isArray(result?.items) ? result.items : [];
}

/* ------------------------------------------------------------ Проверка */

let running = false;

/**
 * Проверить записи Наблюдателя за 2 дня, которые ещё не проверяли.
 * propose — как у Аналитика (analyst.js: proposeNow): уверен — делает, нет — спрашивает. { checked, ok, fixed, asked, unclear }
 * ask — для тестов: вместо ИИ (rows → items)
 */
export async function checkObserver({ now = Date.now(), propose, ask = null } = {}) {
  if (running) return { busy: true };
  if (!ask) {
    const allowed = aiAllowed('analyst');
    if (!allowed.ok) return { off: allowed.code };
  }
  running = true;
  const out = { checked: 0, ok: 0, fixed: 0, asked: 0, unclear: 0 };
  try {
    const rows = q().msgs.all(iso(now - WINDOW_MS), iso(now), ANALYST, MAX_RUN * 4).filter(worthChecking).slice(0, MAX_RUN);
    for (let i = 0; i < rows.length; i += BATCH) {
      const part = rows.slice(i, i + BATCH);
      let items;
      try { items = await (ask || askAi)(part); } catch (err) {
        console.error('Analyst observer check:', err.code || err.message);
        break;
      }
      const byId = new Map(items.map((x) => [String(x.id), x]));
      for (const [n, row] of part.entries()) {
        const a = byId.get(`M${n + 1}`);
        if (!a) continue;
        const res = await handle(row, a, now, propose);
        out.checked += 1;
        out[res] = (out[res] || 0) + 1;
      }
    }
  } finally {
    running = false;
  }
  if (out.checked) console.log(`Analyst checked the Observer: ${out.checked} messages — ${out.ok} right, ${out.fixed} fixed, ${out.asked} asked, ${out.unclear} unclear`);
  return out;
}

async function handle(row, a, now, propose) {
  const rec = recordOf(row);
  const conf = Math.max(0, Math.min(99, Math.round(Number(a.confidence) || 0)));
  const mark = (verdict) => { q().addCheck.run(row.id, iso(now), row.ts, verdict, row.status, conf); return verdict; };
  if (a.verdict === 'unclear') return mark('unclear');
  const { fix, diff } = aiFix(rec, a);
  if (a.verdict !== 'fix' || !diff.length) return mark('ok');
  const plate = fix.to || fix.main[0] || rec.to || rec.main[0] || '';
  const p = {
    key: `obs:${row.id}`, rule: 'obs_fix', kind: 'obs', target: `msg:${row.id}`, confidence: conf,
    // Сообщению больше 2 дней — сам не правит, спрашивает
    ask: now - Date.parse(row.ts) > WINDOW_MS,
    data: { messageId: row.id, ts: row.ts, author: clip(row.author_name, 40) || null, text: clip(row.text, 600),
      plate: plate || null, model: rec.model, record: rec, fix, diff, aiWhy: clip(a.why, 240) || null, aiConf: conf, sig: sigOf(rec) }
  };
  const r = propose ? await propose(p) : 'skipped';
  if (r === 'applied') return mark('fixed');
  if (r === 'asked' || r === 'planned') return mark('asked');
  return mark('unclear');
}

/* ------------------------------------------------------------ Действие, отмена, ответ */

/** Запись не меняли с проверки (и не исправлял человек) */
export function obsStillValid(d) {
  const row = q().msg.get(d.messageId);
  if (!row || (row.edited_by && row.edited_by !== ANALYST)) return false;
  return sigOf(recordOf(row)) === d.sig;
}

/** Исправить запись: by — Аналитик (сам) или владелец / админ (ответ на вопрос). Для «Отменить» — что было */
export function obsApply(d, by) {
  const row = q().msg.get(d.messageId);
  if (!row) return false;
  const data = dataOf(row, d.fix);
  const status = statusOf(d.fix.kind, data.plates, row.status);
  d.before = { kind: row.kind, status: row.status, data: row.data, editedBy: row.edited_by || null, editedAt: row.edited_at || null };
  d.after = { kind: d.fix.kind, status, data: JSON.stringify(data) };
  d.fixSig = sigOf(d.fix);
  setRecord(row.id, { kind: d.fix.kind, status, data, editedBy: by.email, editedAt: nowIso() });
  return true;
}

/** «Отменить»: вернуть запись Наблюдателя (если с тех пор её никто не менял) */
export function obsUndo(d) {
  const row = q().msg.get(d.messageId);
  if (row && d.before && row.edited_by === ANALYST && row.data === d.after?.data && row.kind === d.after?.kind) {
    setRecord(row.id, { ...d.before });
  }
  q().setCheck.run('kept', d.messageId);
}

/** Вопрос больше не нужен (запись поменяли): в точность не идёт */
export function obsGone(d) {
  q().setCheck.run('unclear', d.messageId);
}

export const OBS_ANSWERS = (h, a) => ['fix', 'keep'].includes(a);

/** Ответ владельца или админа: 'fix' — как думает ИИ (запись исправлена человеком), 'keep' — Наблюдатель прав */
export function obsDecide(h, a, by) {
  if (a === 'keep') { q().setCheck.run('kept', h.data.messageId); return null; }
  if (!obsStillValid(h.data)) throw new HttpError(409, 'gone');
  obsApply(h.data, by);
  q().setCheck.run('wrong', h.data.messageId);
  return { fix: true };
}

/** Перепроверка своего исправления: человек потом поправил иначе — ошибка; неделю никто не трогал — верно */
export function obsVerdict(a, d, now = Date.now()) {
  const row = q().msg.get(d.messageId);
  if (!row) return null;
  if (row.edited_by && row.edited_by !== ANALYST) return sigOf(recordOf(row)) === d.fixSig ? 'ok' : 'wrong';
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

/**
 * Точность Наблюдателя за (from, to]: проверено, верно, ошибок (исправил Аналитик или владелец),
 * ждут ответа, ИИ не понял, «не понял» сам Наблюдатель; pct — верно / (верно + ошибок)
 */
export function observerAccuracy(fromIso, toIso) {
  const out = { checked: 0, ok: 0, wrong: 0, asked: 0, unclear: 0, review: 0, pct: null };
  let rows = [];
  try { rows = q().stats.all(fromIso, toIso); } catch { return out; }
  for (const r of rows) {
    out.checked += r.n;
    if (r.rec_status === 'review') out.review += r.n;
    if (r.verdict === 'ok' || r.verdict === 'kept') out.ok += r.n;
    else if (r.verdict === 'fixed' || r.verdict === 'wrong') out.wrong += r.n;
    else if (r.verdict === 'asked') out.asked += r.n;
    else out.unclear += r.n;
  }
  const judged = out.ok + out.wrong;
  out.pct = judged ? Math.round((out.ok / judged) * 100) : null;
  return out;
}

/** Точность низкая: за период проверено (верно + ошибок) не меньше 10 и верных меньше 90 % */
export const accuracyLow = (a) => Boolean(a) && a.pct !== null && a.ok + a.wrong >= 10 && a.pct < OBS_LOW_PCT;

/**
 * Недельный отчёт: точность ниже 90 % — Кадровик ставит админу задачу поправить правила разбора (раз в неделю).
 * weekKey — день начала недели
 */
export async function observerWeekTask(a, weekKey) {
  if (!accuracyLow(a) || db.getSetting('analyst.obs_task_week') === weekKey) return null;
  db.setSetting('analyst.obs_task_week', weekKey);
  const body = {
    title: `👥 Наблюдатель ошибается: верных записей за неделю ${a.pct} %`,
    details: [`Аналитик проверил записи Наблюдателя за неделю: верно ${a.ok}, ошибок ${a.wrong} (исправил Аналитик или вы), ждут ответа ${a.asked}, Наблюдатель сам не понял ${a.review}.`,
      '', `Это меньше ${OBS_LOW_PCT} %. Посмотрите во вкладке «🔎 Аналитик» (журнал, значок 👁), какие отчёты Наблюдатель читает неверно,`,
      'и поправьте правила разбора или попросите сотрудников писать отчёты по шаблону.'].join('\n'),
    priority: 'normal'
  };
  const { createTask, TaskError } = await import('./internalRequests.js');
  const admins = activeStaff().filter((s) => roleOf({ role: s.roleId }) === 'admin');
  const admin = admins.find((s) => s.telegramId) || admins[0] || null;
  const hr = { email: 'ai:head_hr', name: '👥 Кадровик' };
  try {
    return await createTask(hr, { ...body, assigneeEmail: admin?.email || '' }, { quiet: true });
  } catch (err) {
    if (!(err instanceof TaskError) || err.code !== 'bad_assignee') throw err;
    return createTask(hr, { ...body, assigneeEmail: '' }, { quiet: true });
  }
}

/** Точность за сегодня и за 7 дней — для карточки Наблюдателя и Кадровика */
export function observerAccuracyNow(now = Date.now()) {
  const local = new Date(now + BKK_MS);
  const dayStart = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - BKK_MS;
  return { today: observerAccuracy(iso(dayStart), iso(now)), week: observerAccuracy(iso(now - 7 * DAY_MS), iso(now)),
    last: db.getSetting('analyst.obs_slot') || null, low: OBS_LOW_PCT };
}
