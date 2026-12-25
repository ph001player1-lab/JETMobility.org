/**
 * ============================================================================
 * 🔎 Аналитик — расхождения инвентаризации (решение владельца 25.12, inventory.js)
 * ============================================================================
 * Проверку завершили, а что-то не сошлось. Сначала Аналитик ищет ответ сам:
 *   — статус уже изменился (выдали, вернули, в ремонте, увезли на стоянку) — расхождения больше нет;
 *   — в свежих сообщениях рабочей группы сказано, где машина («at Yamaha service») — читает ИИ, от 90 %.
 * Чего не нашёл — остаётся в окне инвентаризации, с кнопками. В группу не спрашивает (решение владельца 25.12: одно
 * сообщение на 15 машин менеджеру слишком долго и сложно). Вопрос в группу выключен настройкой ASK_KEY, код оставлен:
 * одним сообщением, с отметкой @ менеджера, номерами по порядку. Отвечать можно
 * частями: «1 at Yamaha service, 2 returned». «returned» — закрывает аренду, как в вопросе «вернули?»; «rented» —
 * просит прислать отчёт о выдаче. Остальные ответы — только пояснение в инвентаризации: статусы она не меняет.
 * Очередь, напоминания и отправка — analystQuestions.js
 * ============================================================================
 */
import * as db from './db.js';
import { DAY_MS } from './util.js';
import { plateKey } from './fleet.js';
import { lastFinished, openOf, saveAnswer, withParking } from './inventory.js';

const WAIT_MS = 30 * 60000;       // полчаса после завершения: вдруг отчёт пришлют сами
const ASK_MAX = 15;               // машин в одном сообщении
const MSG_DAYS = 14;              // сообщения группы о машине — за две недели
const SURE = 90;
const CLUES_KEY = 'inventory.clues';
export const ASK_KEY = 'inventory.group_ask';   // '1' — спрашивать в группе; по умолчанию нет

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const clip = (s, n = 200) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const dm = (iso) => (iso ? `${String(iso).slice(8, 10)}.${String(iso).slice(5, 7)}` : '…');
const bkkDm = (iso) => dm(new Date(Date.parse(iso) + 7 * 3600000).toISOString());

export const keyOf = (invId) => `inventory:${invId}`;

let Q = null;
const q = () => Q || (Q = {
  row: db.raw.prepare('SELECT state, asked_at, data FROM analyst_questions WHERE key = ?'),
  msgs: db.raw.prepare(`SELECT DISTINCT m.id, m.ts, m.author_name, m.text FROM wa_messages m JOIN wa_message_plates p ON p.message_id = m.id
    WHERE p.plate = ? AND m.ts >= ? AND m.status != 'ignored' AND COALESCE(m.text, '') != '' AND instr(m.text, '[portal ') = 0 ORDER BY m.ts DESC LIMIT 5`)
});

/* ------------------------------------------------------------ Ищет ответ сам */

const NOTE_DAYS = 45; // дальше дата события ничего не объясняет

/** Статус уже изменился — расхождения нет. Возвращает, сколько закрыл */
export function settleByStatus(inv, cars, at) {
  let n = 0;
  for (const x of openOf(inv.id)) {
    const car = cars.find((c) => c.vehicleId === x.vehicleId);
    // Дата последнего события машины; старая к этой проверке не относится
    const recent = car?.last && Date.parse(at) - Date.parse(car.last.at) < NOTE_DAYS * DAY_MS;
    const last = recent ? { by: car.last.by || '', note: bkkDm(car.last.at) } : { by: '', note: '' };
    let a = null;
    if (!car) a = 'sold';
    else if (x.type === 'missing' && car.status === 'rent') a = 'rented';
    else if (x.type === 'missing' && car.status === 'service') a = 'repair';
    else if (x.type === 'missing' && car.parking) { a = 'other_place'; last.note = car.parking.name || ''; }
    else if (x.type === 'rent' && car.status !== 'rent') a = 'returned';
    if (!a) continue;
    saveAnswer(inv.id, x.vehicleId, { a, ...last, at, src: 'report' });
    n += 1;
  }
  return n;
}

const CLUE_SCHEMA = { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: {
  type: 'object', additionalProperties: false, required: ['n', 'where', 'place', 'message', 'confidence'], properties: {
    n: { type: 'integer' }, where: { type: 'string', enum: ['service', 'other_place', 'client_visit', 'not_said'] },
    place: { type: 'string' }, message: { type: 'integer' }, confidence: { type: 'integer' } } } } } };
const CLUE_SYSTEM = `You help with a stock check of a vehicle rental company in Phuket. For each vehicle you get why it is a question and recent messages of the work group about it (newest first, English, Russian or Thai).
Say where the vehicle is right now only if a message clearly says so and nothing newer contradicts it: «service» — at an outside workshop or dealer, «other_place» — parked somewhere else, «client_visit» — the client brought it for a check or a swap and the rental goes on. Otherwise «not_said». Never guess. message — the number of the message that says it, place — the place in a few words.`;

/** Сообщения группы о машинах, которых не хватает: сказано, где они? Один раз на проверку */
async function readClues(inv, now, ai = null) {
  if (db.getSetting(CLUES_KEY) === String(inv.id)) return 0;
  const items = openOf(inv.id).slice(0, 20).map((x) => ({ ...x, msgs: q().msgs.all(plateKey(x.plate), new Date(now - MSG_DAYS * DAY_MS).toISOString()) })).filter((x) => x.msgs.length);
  let n = 0;
  if (items.length) {
    const text = items.map((x, i) => `${i + 1}. ${x.model} #${x.plate} — ${x.type === 'missing' ? 'should be on our lot, but was not found' : 'is rented in the portal, but was found on our lot'}.\n${x.msgs
      .map((m, j) => `[${j + 1}] ${String(m.ts).slice(0, 16)} ${m.author_name || ''}: ${clip(m.text, 500)}`).join('\n')}`).join('\n\n');
    try {
      const ask = ai || (async (content) => (await (await import('./ai/claude.js')).askStructured({ system: CLUE_SYSTEM, content: [{ type: 'text', text: content }],
        schema: CLUE_SCHEMA, purpose: 'inventory_clue', bot: 'analyst', effort: 'medium', staff: null })).result);
      const r = await ask(`Stock check: ${inv.at}.\n\n${text}`);
      for (const c of r?.items || []) {
        const x = items[c.n - 1];
        const m = x?.msgs[c.message - 1];
        const a = { service: 'other_service', other_place: 'other_place', client_visit: 'visit' }[c.where];
        if (!m || !a || c.confidence < SURE || (a === 'visit') !== (x.type === 'rent')) continue;
        saveAnswer(inv.id, x.vehicleId, { a, note: clip(c.place, 80), by: m.author_name || '', at: m.ts, src: 'report', quote: clip(m.text, 160) });
        n += 1;
      }
    } catch (err) {
      console.error('Analyst inventory: reading messages failed:', err.code || err.message);
    }
  }
  db.setSetting(CLUES_KEY, String(inv.id));
  return n;
}

/* ------------------------------------------------------------ Вопрос в группу */

const stateEn = (x) => (x.type === 'rent' ? `rented until ${x.until ? dm(x.until) : '…'} in the portal`
  : { service: 'in repair', reserve: 'booked, not issued yet' }[x.status] || 'free');
const itemsOf = (list) => list.map((x, i) => ({ n: i + 1, vehicleId: x.vehicleId, plate: x.plate, what: `${x.model} #${x.plate}`, type: x.type, state: stateEn(x) }));

/** Дело в очередь: { key, deal, prio, data } или null. Сначала — всё, что находит сам */
export async function inventoryCandidate(cars, now = Date.now(), ai = null) {
  const inv = lastFinished(now);
  if (!inv) return null;
  settleByStatus(inv, withParking(cars), new Date(now).toISOString());
  if (now - Date.parse(inv.finishedAt) < WAIT_MS || q().row.get(keyOf(inv.id))) return null;
  await readClues(inv, now, ai);
  if (db.getSetting(ASK_KEY) !== '1') return null;
  // Сначала — кого не хватает: это важнее
  const list = openOf(inv.id).slice(0, ASK_MAX);
  if (!list.length) return null;
  return { key: keyOf(inv.id), deal: 'inventory', prio: -1, data: { kind: 'inventory', what: 'Stock check', plate: null, invId: inv.id, day: inv.at, expected: inv.expected, found: inv.found, items: itemsOf(list) } };
}

/** О каких машинах ещё ждём ответа */
export function inventoryLeft(d) {
  const open = new Set(openOf(d.invId).map((x) => x.vehicleId));
  return (d.items || []).filter((x) => !x.a && open.has(x.vehicleId));
}

/** Перед отправкой: без тех, чьё расхождение уже закрылось, номера заново */
export const freshItems = (d) => inventoryLeft(d).map((x, i) => ({ ...x, n: i + 1 }));

export function inventoryText(d) {
  const line = (x) => `${x.n}. ${x.what} — ${x.state}`;
  const missing = d.items.filter((x) => x.type === 'missing');
  const rent = d.items.filter((x) => x.type === 'rent');
  const say = [missing[0] ? `${missing[0].n} at Yamaha service` : '', missing[1] ? `${missing[1].n} rented` : '', rent[0] ? `${rent[0].n} returned` : ''].filter(Boolean).join(', ');
  return [`📋 ${d.tag ? `@${d.tag.at} ` : ''}Stock check ${bkkDm(d.day)}: ${d.found} of ${d.expected} vehicles found. Please help with ${d.items.length === 1 ? 'this one' : 'these'}:`,
    missing.length ? `❌ Not found here — where ${missing.length === 1 ? 'is it' : 'are they'}?\n${missing.map(line).join('\n')}` : '',
    rent.length ? `⚠️ Standing here, but rented in the portal — returned?\n${rent.map(line).join('\n')}` : '',
    `Reply to this message with the numbers, for example: «${say}». You can answer in parts.`].filter(Boolean).join('\n');
}

/** Напоминание: только то, о чём ещё не ответили */
export const pingText = (d) => `still open: ${inventoryLeft(d).map((x) => `${x.n}. #${x.plate}`).join(', ')}`;

/* ------------------------------------------------------------ Ответ */

const WORDS = [
  ['returned', /\b(returned|came back|is back|rent(?:al)? (?:is )?(?:over|finished|ended))\b|вернул|возвращ|คืนแล้ว|คืนรถ/i],
  ['rented', /\b(rented|on rent|in rent|on rental|with (?:the |a )?(?:client|customer)|issued)\b|в аренде|у клиента|выдал|ลูกค้าเช่า|เช่าอยู่|ติดเช่า/i],
  ['other_service', /\b(service|repair|repairing|workshop|garage|mechanic|dealer|fixing)\b|сервис|ремонт|ซ่อม|อู่|ศูนย์/i],
  ['sold', /\bsold\b|продан|ขายแล้ว/i],
  ['visit', /\b(swap|exchange|check[- ]?up|stopped by|came (?:for|to)|visit)\b|заехал|на замену|แวะ/i],
  ['here', /\b(it'?s here|is here|here now|found it|we have it|on the lot|in the (?:shop|office|showroom))\b|на месте|стоит здесь|нашл|อยู่ที่ร้าน|เจอแล้ว/i],
  ['unknown', /\b(don'?t know|do not know|no idea|not sure)\b|не знаю|ไม่รู้|ไม่ทราบ/i],
  ['other_place', /\b(parked|parking|at (?:the )?(?:home|airport|hotel|house|villa|port|old town|kata|karon|patong|rawai|chalong|kamala|bang tao)|old town)\b|стоянк|припаркован|ที่จอด/i]
];
const DOUBT = /\bnot\b|n'?t\b|\bnever\b|\?|\bwill\b|\btomorrow\b|\blater\b|\bmaybe\b|\bне\b|завтра|потом|ไม่|พรุ่งนี้/i;

/** Одно значение по словам; два разных, отрицание или «завтра» — null (прочитает ИИ) */
function meaning(text, type) {
  const hits = WORDS.filter(([, re]) => re.test(text)).map(([k]) => k);
  if (hits.length === 1 && hits[0] === 'unknown') return 'unknown';
  if (hits.length !== 1 || DOUBT.test(text)) return null;
  // «returned» о той, которой не хватает, и «rented» о той, что стоит здесь, — ничего не объясняет
  if ((hits[0] === 'returned' && type === 'missing') || (hits[0] === 'rented' && type === 'rent')) return null;
  return hits[0];
}

/** Ответ словами → { got: Map(n → { a, note }), rest } — rest: что-то осталось непонятым */
export function parseReply(text, items) {
  const got = new Map();
  let rest = false;
  const parts = items.length === 1 ? [String(text)] : String(text).split(/[\n;]|,(?=\s*#?\d)|\band\b(?=\s*#?\d)|\.\s+(?=#?\d)/i).map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    const nums = [...part.matchAll(/\d{1,4}/g)].map((m) => m[0]);
    const byPlate = items.filter((x) => nums.includes(plateKey(x.plate)));
    const lead = /^#?(\d{1,2})(?=$|[\s.):–-])/.exec(part);
    const x = byPlate.length === 1 ? byPlate[0] : byPlate.length ? null : lead ? items.find((y) => y.n === Number(lead[1])) : items.length === 1 ? items[0] : null;
    const a = x ? meaning(part, x.type) : null;
    if (x && a) got.set(x.n, { a, note: clip(part.replace(/^#?\d{1,4}\s*[.):–-]?\s*/, ''), 120) });
    else rest = true;
  }
  return { got, rest };
}

const ANSWER_SCHEMA = { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: {
  type: 'object', additionalProperties: false, required: ['n', 'meaning', 'place', 'confidence'], properties: {
    n: { type: 'integer' }, meaning: { type: 'string', enum: ['returned', 'rented', 'service', 'other_place', 'here', 'client_visit', 'sold', 'unknown', 'unclear'] },
    place: { type: 'string' }, confidence: { type: 'integer' } } } } } };

async function readByAi(question, items, text) {
  const { askStructured } = await import('./ai/claude.js');
  const { result } = await askStructured({
    system: `You read answers of rental company staff in a WhatsApp work group (English, Russian or Thai, often brief). The bot asked about several numbered vehicles after a stock check; one message may answer several of them, or only some.
Return only the vehicles the answer is about. returned — the rental is over, the vehicle is back; rented — a client has it now; service — at an outside workshop; other_place — it stands somewhere else (place — where); here — it is on our lot after all; client_visit — the client only came by, the rental goes on; sold; unknown — the person does not know. Plans for later («will return tomorrow») are «unclear». Never guess.`,
    content: [{ type: 'text', text: `Question:\n${question}\n\nAnswer: ${text}` }], schema: ANSWER_SCHEMA, purpose: 'analyst_answer', bot: 'analyst', effort: 'medium', staff: null });
  const a = { service: 'other_service', client_visit: 'visit' };
  return new Map((result?.items || []).filter((x) => x.meaning !== 'unclear' && x.confidence >= SURE && items.some((y) => y.n === x.n))
    .map((x) => [x.n, { a: a[x.meaning] || x.meaning, note: clip(x.place || text, 120) }]));
}

/**
 * Ответ группы. deps: { read — ИИ (тесты), returned(item) → 'done' или код — закрыть аренду }.
 * Меняет d.items и пояснения проверки. → { understood, left, reports: [машины, по которым нужен отчёт о выдаче] }
 */
export async function takeAnswer(row, d, text, by, at, { returned, read = readByAi } = {}) {
  const waiting = inventoryLeft(d);
  let { got, rest } = parseReply(text, waiting);
  if (rest) {
    try {
      const ai = await read(row.question, waiting, text);
      got = new Map([...got, ...ai]);
    } catch (err) {
      console.error('Analyst inventory answer: AI failed:', err.code || err.message);
    }
  }
  const reports = [];
  for (const [n, r] of got) {
    const x = waiting.find((y) => y.n === n);
    if (!x) continue;
    let a = r.a;
    if (a === 'returned' && x.type === 'rent') {
      const res = returned ? await returned(x).catch((err) => { console.error('Analyst inventory: return failed:', err.message); return 'error'; }) : 'done';
      x.applied = res === 'done';
      // Закрыть аренду не вышло — расхождение остаётся в портале
      if (!x.applied) a = 'unknown';
    }
    if (a === 'rented' && x.type === 'missing') reports.push(x);
    x.a = a;
    saveAnswer(d.invId, x.vehicleId, { a, note: r.note, by, at, src: 'group' });
  }
  return { understood: got.size, left: inventoryLeft(d).length, reports };
}

/** Состояние вопроса — для окна инвентаризации */
export function questionOf(invId) {
  const r = q().row.get(keyOf(invId));
  if (!r || r.state === 'gone') return null;
  const d = parse(r.data, {});
  return { state: r.state, at: r.asked_at, left: inventoryLeft(d).length, total: (d.items || []).length };
}
