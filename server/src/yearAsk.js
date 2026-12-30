/**
 * ============================================================================
 * «Какого года машина?» — вопрос менеджеру о модели, про которую спрашивают клиенты (решение владельца 30.12)
 * ============================================================================
 * Год выпуска клиенты спрашивают чаще всего, а в карточках он почти у всех пуст: бот не знает и ждёт человека.
 * Спрашиваем только то, что нужно: модель, о годе которой клиент уже спросил, а в карточке года нет. Одно короткое
 * сообщение в рабочий день, не больше трёх машин. Остальные годы Аналитик берёт с фото техпаспортов (analystPhotos.js).
 * Год из ответа пишет в карточку сам (правило `year_said`), его можно отменить. Непонятный ответ никого не держит:
 * вопрос закрывается и повторится через две недели; «не знаю» — через полгода.
 *
 * Отправка, приём ответа — analystQuestions.js (вид `year`).
 * ============================================================================
 */
import * as db from './db.js';
import { listVehicles } from './fleetStore.js';
import { plateKey } from './fleet.js';
import { isSold } from './sold.js';
import { namedModels } from './botPick.js';
import { DAY_MS } from './util.js';

export const YEAR_RULES = { year_said: 93 };
export const YEAR_MAX = 3;              // машин в одном вопросе («простыни не выкатывать»)
const DEMAND_DAYS = 60;                 // о чём спрашивали за два месяца
const AGAIN_DAYS = { unclear: 14, none: 180, year: 14 };

// «What year is…», «год выпуска», «какого года», «2026 model year», «новее 2025»
const YEAR_WORDS = /\b(?:model )?years?\b(?! or longer)|\bhow old\b|(?<!\p{L})год(?:а|у|ом)?(?!\p{L})|(?<!\p{L})года? выпуска|ปี(?:รุ่น|อะไร|ไหน)|年份|哪年/iu;

let q = null;
const queries = () => (q ||= {
  unknown: db.raw.prepare('SELECT chat_key, question FROM bot_unknown WHERE at >= ?'),
  asked: db.raw.prepare("SELECT data, COALESCE(answered_at, asked_at, at) AS at FROM analyst_questions WHERE key LIKE 'year:%' AND at >= ?")
});

const nameOf = (v) => v.clientModel || `${v.brand || ''} ${v.model || ''}`.trim();
const noYear = (v) => !String(v.year || '').trim();
const fleet = () => listVehicles().filter((v) => v.plate && !isSold(v.plate));

/** Сколько разных клиентов спросили год каждой модели → Map(модель → число) */
export function yearDemand(now = Date.now()) {
  const names = [...new Set(fleet().map(nameOf).filter(Boolean))];
  const chats = new Map();
  for (const r of queries().unknown.all(new Date(now - DEMAND_DAYS * DAY_MS).toISOString())) {
    if (!YEAR_WORDS.test(r.question || '')) continue;
    for (const m of namedModels(r.question, names)) chats.set(m, (chats.get(m) || new Set()).add(r.chat_key));
  }
  return new Map([...chats].map(([m, set]) => [m, set.size]));
}

/** Машины, о которых недавно уже спрашивали: рано повторять */
function restingIds(now) {
  const out = new Set();
  for (const r of queries().asked.all(new Date(now - AGAIN_DAYS.none * DAY_MS).toISOString())) {
    let d = {};
    try { d = JSON.parse(r.data || '{}'); } catch { /* старая запись */ }
    if (now - Date.parse(r.at) < (AGAIN_DAYS[d.result] || AGAIN_DAYS.unclear) * DAY_MS) for (const x of d.items || []) out.add(x.vehicleId);
  }
  return out;
}

/** Что спросить сегодня: модель, о которой спросило больше всего клиентов → { model, items, clients } или null */
export function yearAskItem(now = Date.now()) {
  const demand = [...yearDemand(now)].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (!demand.length) return null;
  const rest = restingIds(now);
  const cars = fleet().filter((v) => noYear(v) && !rest.has(v.id));
  for (const [model, clients] of demand) {
    const items = cars.filter((v) => nameOf(v) === model).slice(0, YEAR_MAX).map((v) => ({ vehicleId: v.id, plate: v.plate }));
    if (items.length) return { model, items, clients };
  }
  return null;
}

/** Есть ли в вопросе машина, у которой года всё ещё нет */
export const yearLeft = (d) => {
  const ids = new Set((d.items || []).map((x) => x.vehicleId));
  return fleet().some((v) => ids.has(v.id) && noYear(v));
};

/** Текст вопроса — по-английски, как все вопросы группы */
export function yearText(d) {
  const one = d.items.length === 1;
  const [a, b] = d.items;
  return [`📅 Clients ask the model year: ${d.model}${one ? ` #${a.plate}` : ''}. What year is it?`,
    ...(one ? [] : [d.items.map((x) => `#${x.plate}`).join(', ')]),
    one ? 'Reply with the year, for example «2022». If you don\'t know — «don\'t know».'
      : `Reply like «${plateKey(a.plate)} 2022, ${plateKey(b.plate)} 2023», or just one year if they are the same. If you don't know — «don't know».`].join('\n');
}

const DONT_KNOW = /\b(?:don['’`]?t|dont|do not|not) (?:know|sure|remember)\b|\bno idea\b|\bunknown\b|не\s*(?:зна|помн|увер)\p{L}*|ไม่(?:ทราบ|รู้|แน่ใจ)/iu;

/**
 * Годы из ответа → { years: Map(id машины → год), none }. «2022» — всем машинам вопроса; «7051 2022, 7046 - 2023» — каждой
 * своё; тайский год (2565) переводим. Два разных года одной машине («2022 or 2023») — не ответ
 */
export function readYears(text, items, now = Date.now()) {
  const last = new Date(now).getUTCFullYear() + 1;
  const cars = new Map(items.map((x) => [plateKey(x.plate), x.vehicleId]));
  const named = new Set();
  const tokens = [];
  for (const m of String(text || '').matchAll(/(?<!\d)\d{3,5}(?!\d)/g)) {
    const id = cars.get(plateKey(m[0]));
    // Номер машины бывает похож на год («2023»): первый раз это номер
    if (id !== undefined && !named.has(id)) { named.add(id); tokens.push({ id }); continue; }
    const y = Number(m[0]) > 2400 ? Number(m[0]) - 543 : Number(m[0]);
    if (y >= 1990 && y <= last) tokens.push({ y });
  }
  const said = new Map();
  const add = (id, y) => said.set(id, (said.get(id) || new Set()).add(y));
  if (!named.size) for (const t of tokens) for (const x of items) add(x.vehicleId, t.y);
  else {
    // «7051 2022, 7046 2023» — год после номера; «2022 — 7051, 2023 — 7046» — год перед номером
    const list = tokens[0].y ? [...tokens].reverse() : tokens;
    let group = [];
    let closed = false;
    for (const t of list) {
      if (t.y) { for (const id of group) add(id, t.y); closed = true; continue; }
      if (closed) { group = []; closed = false; }
      group.push(t.id);
    }
  }
  const years = new Map([...said].filter(([, set]) => set.size === 1).map(([id, set]) => [id, [...set][0]]));
  return { years, none: !said.size && DONT_KNOW.test(String(text || '')) };
}

/** Ответ → что записать в карточки: { result: 'year' | 'none' | 'unclear', proposals } */
export function yearAnswer(row, d, replies, now = Date.now()) {
  const byId = new Map(fleet().map((v) => [v.id, v]));
  const got = new Map();
  let none = false;
  for (const r of replies) {
    const a = readYears(r.text, d.items || [], now);
    none ||= a.none;
    for (const [id, year] of a.years) got.set(id, { year, r });
  }
  const proposals = [...got].flatMap(([id, { year, r }]) => {
    const v = byId.get(id);
    return !v || !noYear(v) ? [] : [{ key: `year:${id}:${year}`, rule: 'year_said', kind: 'field', target: `veh:${id}`, confidence: YEAR_RULES.year_said,
      data: { vehicleId: id, plate: v.plate, model: nameOf(v), field: 'year', value: String(year), from: `answer:${row.id}`, note: String(r.text || '').slice(0, 160), at: r.ts, question: row.id } }];
  });
  return { result: got.size ? 'year' : none ? 'none' : 'unclear', proposals };
}
