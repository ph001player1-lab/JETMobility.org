/**
 * ============================================================================
 * Заявка ↔ бронь или аренда, которую оформили не из заявки (решение владельца 11.12)
 * ============================================================================
 * Клиент пришёл в офис и взял другую технику, менеджер написал отчёт BOOKING или RENT в рабочую
 * группу (или оформил бронь и договор в портале, но не из заявки) — заявка об этом не знала.
 * Теперь:
 *  - сам (обход раз в 2 минуты): свежая бронь или аренда, у клиента которой тот же телефон или ник
 *    Telegram, что у открытой заявки, привязывается к ней: в карточке — техника, госномер и даты,
 *    этап заявки меняется сам. Совпало только имя — портал спрашивает ведущего заявки
 *    «Это аренда по заявке #N?» (карточка заявки и ⚠), сам не привязывает;
 *  - руками: перетащили заявку на «Бронь» или «Аренда» — окно «Оформить сейчас / Уже оформлено /
 *    Оформят позже»; «Уже оформлено» — выбрать из свежих броней и аренд (portal + группа);
 *  - заявка на «Бронь» или «Аренда» без техники дольше 2 рабочих часов — строка в ⚠ (отдел продаж).
 * Ссылки — как у отметки агента: «group:<id сообщения>» (отчёт группы), «portal:<id события>».
 * Бронь и договор, сделанные из самой заявки (в форме requestId), — уже её: их здесь не трогаем.
 * ============================================================================
 */
import * as db from './db.js';
import { nowIso, DAY_MS, workingMinutes } from './util.js';
import { HttpError, sendJson, readJson } from './http.js';
import { can } from './roles.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { infoOfReport } from './agentMarks.js';
import { tail9 } from './agentClients.js';
import { getFleet, plateKey, wsOnlyPlan } from './fleet.js';
import { getWsSnapshotRaw } from './ws/sync.js';
import { chatForRequest } from './botChats.js';

const SCAN_BACK_MS = 14 * DAY_MS;
const PICK_BACK_MS = 30 * DAY_MS;
const OPEN_BACK_MS = 45 * DAY_MS;
export const UNLINKED_MIN = 120;      // столько рабочих минут заявка может стоять на «Бронь» / «Аренда» без техники

const q = {
  linked: db.raw.prepare("SELECT * FROM request_links WHERE state = 'linked' ORDER BY at, id"),
  asks: db.raw.prepare("SELECT * FROM request_links WHERE state = 'ask' ORDER BY at, id"),
  byRef: db.raw.prepare("SELECT * FROM request_links WHERE ref = ? AND state = 'linked'"),
  one: db.raw.prepare('SELECT * FROM request_links WHERE request_id = ? AND ref = ?'),
  withdrawn: db.raw.prepare(`SELECT l.id, l.request_id, l.ref, m.repeat_of FROM request_links l JOIN wa_messages m ON l.ref = 'group:' || m.id
    WHERE l.state IN ('linked', 'ask') AND m.status = 'ignored'`),
  moveRef: db.raw.prepare('UPDATE request_links SET ref = ? WHERE id = ?'),
  drop: db.raw.prepare('DELETE FROM request_links WHERE id = ?'),
  seen: db.raw.prepare('SELECT request_id, ref, kind, state, by_email FROM request_links'),
  add: db.raw.prepare(`INSERT INTO request_links (request_id, ref, kind, plate, model, date_from, date_to, client, state, how, by_email, by_name, at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(request_id, ref) DO UPDATE SET state = excluded.state, how = excluded.how, by_email = excluded.by_email, by_name = excluded.by_name, at = excluded.at,
      kind = excluded.kind, plate = excluded.plate, model = excluded.model, date_from = excluded.date_from, date_to = excluded.date_to, client = excluded.client`),
  reports: db.raw.prepare(`SELECT id, ts, kind, author, author_name, text, data FROM wa_messages
    WHERE kind IN ('booking', 'issue') AND status != 'ignored' AND ts >= ? ORDER BY ts`),
  events: db.raw.prepare(`SELECT * FROM vehicle_events WHERE kind IN ('reserve', 'rent') AND undone_at IS NULL AND at >= ? ORDER BY at`),
  opForm: db.raw.prepare('SELECT form FROM op_drafts WHERE id = ?'),
  docData: db.raw.prepare('SELECT data FROM documents WHERE id = ?'),
  // Вопросы тоже (решение 22.12): клиент спросил, а потом пришёл и взял — заявка-вопрос привязывается по телефону или нику
  open: db.raw.prepare(`SELECT * FROM requests WHERE status IN ('new', 'taken') AND channel != 'test' AND archived_at IS NULL AND merged_into IS NULL AND (sender IS NULL OR sender != 'staff')
    AND created_at >= ? ORDER BY id DESC`),
  note: db.raw.prepare('INSERT INTO request_notes (request_id, at, by_email, by_name, kind, text) VALUES (?, ?, ?, ?, ?, ?)'),
  request: db.raw.prepare('SELECT * FROM requests WHERE id = ?')
};

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const dm = (iso) => (iso ? `${String(iso).slice(8, 10)}.${String(iso).slice(5, 7)}` : '…');
const day = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : null);
/** Модель без пояснений в скобках: «Honda ADV 350 (2024)» → «honda adv 350» */
export const modelKey = (m) => String(m || '').replace(/\s*\(.*$/, '').trim().toLowerCase().replace(/\s+/g, ' ');

/* ------------------------------------------------------------ Имена */

// Имена латиницей и кириллицей сравниваем через латиницу: «Иван» = «Ivan»
const CYR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
  п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
const STOP = new Set(['mr', 'mrs', 'ms', 'client', 'customer', 'contact', 'whatsapp', 'telegram', 'agent', 'portal', 'hotel', 'phone', 'tel']);
const wordsOf = (s) => String(s || '').replace(/@\w+/g, ' ').toLowerCase().replace(/[а-яё]/g, (c) => CYR[c] ?? c).replace(/[^a-z]+/g, ' ')
  .split(' ').filter((w) => w.length >= 3 && !STOP.has(w));

/** Тот же человек по имени: все слова короткого имени есть в длинном («Ivan» и «Ivan Petrov») */
export function sameName(a, b) {
  const x = wordsOf(a);
  const y = wordsOf(b);
  if (!x.length || !y.length) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.every((w) => long.includes(w));
}

const nickOf = (s) => (/@([a-z0-9_]{4,32})/i.exec(String(s || ''))?.[1] || '').toLowerCase();
const nameOfContact = (s) => String(s || '').replace(/@\w+/g, ' ').replace(/\+?\d[\d\s()-]{5,}\d/g, ' ').replace(/[,;|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

/* ------------------------------------------------- Брони и аренды (кандидаты) */

/**
 * Свежие брони и аренды: отчёты группы и события портала.
 * { ref, kind: 'booking'|'rent', plate, model, from, to, name, phone, nick, at, by, owner } — owner: заявка,
 * из которой бронь или договор сделаны в портале (тогда она уже её)
 */
export async function candidates(sinceMs, now = Date.now()) {
  const since = new Date(sinceMs).toISOString();
  let models = new Map();
  let types = new Map();
  try {
    const { units } = await getFleet();
    models = new Map(units.map((u) => [plateKey(u.plate), u.model]));
    // Машина или мото: по госномеру, без номера — по модели (отчёт о брони бывает без госномера)
    types = new Map([...units.map((u) => [modelKey(u.model), u.type]), ...units.map((u) => [plateKey(u.plate), u.type])]);
  } catch { models = new Map(); }
  const typeOf = (plate, model) => types.get(plateKey(plate)) || types.get(modelKey(model)) || null;
  const out = [];
  for (const row of q.reports.all(since)) {
    if (String(row.text || '').includes('[portal ')) continue;
    const info = infoOfReport(row);
    const plate = info.plates[0] || '';
    out.push({ ref: info.ref, kind: info.kind === 'issue' ? 'rent' : 'booking', plate, model: info.model || models.get(plateKey(plate)) || '',
      type: typeOf(plate, info.model), from: day(info.from), to: day(info.to), name: nameOfContact(info.contact), phone: tail9(info.contact) || '', nick: nickOf(info.contact),
      at: row.ts, by: row.author_name || null, owner: null });
  }
  for (const e of q.events.all(since)) {
    let owner = null;
    if (e.op_id) owner = Number(parse(q.opForm.get(e.op_id)?.form, {})?.requestId) || null;
    if (!owner && e.doc_id) owner = Number(parse(q.docData.get(e.doc_id)?.data, {})?.requestId) || null;
    out.push({ ref: `portal:${e.id}`, kind: e.kind === 'rent' ? 'rent' : 'booking', plate: e.plate || e.plate_key || '', model: models.get(plateKey(e.plate || e.plate_key)) || '',
      type: typeOf(e.plate || e.plate_key, ''), from: day(e.date_from), to: day(e.date_to), name: String(e.client_name || '').trim().slice(0, 80), phone: tail9(e.client_phone) || '', nick: nickOf(e.client_name),
      at: e.at, by: e.by_name || null, owner });
  }
  return out.filter((c) => Date.parse(c.at) <= now).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/**
 * Брони, которые есть только в Автопрокате (в портале их нет, решение 22.12): «ws:<госномер>:<с>».
 * Клиента Автопрокат не отдаёт — такая бронь подходит к заявке только по модели и датам (Аналитик);
 * предупреждение «перенести в портал» при этом остаётся
 */
export async function wsCandidates(now = Date.now()) {
  const raw = getWsSnapshotRaw();
  if (!raw) return [];
  const list = await wsOnlyPlan(raw).catch(() => []);
  const at = new Date(Math.min(now, Date.parse(raw.updatedAt || '') || now)).toISOString();
  return list.filter((p) => p.kind === 'reserve' && day(p.from) && plateKey(p.plate))
    .map((p) => ({ ref: `ws:${plateKey(p.plate)}:${day(p.from)}`, kind: 'booking', plate: p.plate, model: p.model || '', from: day(p.from), to: day(p.to),
      name: '', phone: '', nick: '', at, by: null, owner: null, ws: true }));
}

/** Брони и аренды для сверки с заявками: портал, группа и брони только в Автопрокате */
export async function allCandidates(sinceMs, now = Date.now()) {
  return [...await candidates(sinceMs, now), ...await wsCandidates(now)];
}

/** С какого времени искать брони и аренды: от самой старой открытой заявки (минус сутки), не дальше 45 дней */
export function scanSince(open, now = Date.now()) {
  const oldest = Math.min(now, ...open.map((r) => Date.parse(r.created_at)).filter(Number.isFinite));
  return Math.max(now - OPEN_BACK_MS, oldest - DAY_MS);
}

/** Как бронь или аренда совпадает с клиентом заявки: 'phone' | 'nick' | 'name' | null */
export function matchOf(c, r) {
  const phones = [tail9(r.client_phone), tail9(chatForRequest(r)?.phone)].filter(Boolean);
  if (c.phone && phones.includes(c.phone)) return 'phone';
  if (c.nick && r.client_username && c.nick === String(r.client_username).replace(/^@/, '').toLowerCase()) return 'nick';
  // Имя — только если телефоны не противоречат (у обоих есть и разные — другой человек)
  if (c.phone && phones.length) return null;
  return c.name && sameName(c.name, r.client_name) ? 'name' : null;
}

/* ---------------------------------- Какой из заявок клиента подходит сделка */

/** Машина или мото: 'car' | 'bike' | null (вопрос без модели). Скутер и мотоцикл — одно и то же */
export const wheels = (type) => (!type ? null : type === 'car' ? 'car' : 'bike');

/**
 * Те же даты: дни пересекаются и начало не дальше 3 дней (клиент сдвинул выдачу или взял на день позже).
 * null — у заявки или сделки дат нет
 */
export function sameTrip(c, r) {
  const rf = day(r.date_from);
  if (!rf || !c.from) return null;
  const rt = day(r.date_to) || rf;
  return rf <= (c.to || c.from) && rt >= c.from && Math.abs(Date.parse(rf) - Date.parse(c.from)) <= 3 * DAY_MS;
}

// «Xmax300» = «XMAX 300»: слова модели, буквы отдельно от цифр
const modelWords = (m) => modelKey(m).replace(/([a-zа-яё])(\d)/gi, '$1 $2').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
function likeModel(a, b) {
  const x = modelWords(a);
  const y = modelWords(b);
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 2 && short.every((w) => long.includes(w));
}

/**
 * Насколько бронь или аренда клиента подходит именно этой его заявке (когда заявок несколько):
 * те же даты важнее модели, модель — важнее «машина или мото». Другие даты — минус
 */
export function fitScore(c, r) {
  const trip = sameTrip(c, r);
  const a = wheels(c.type);
  const b = wheels(r.vehicle_type);
  return (trip ? 4 : trip === false ? -4 : 0) + (likeModel(c.model, r.model) ? 2 : 0) + (a && b ? (a === b ? 1 : -3) : 0);
}

const view = (l) => ({ ref: l.ref, kind: l.kind, plate: l.plate || '', vehicle: l.model || '', from: l.date_from, to: l.date_to, client: l.client || '', how: l.how || null, by: l.by_name || null, at: l.at });

/** Привязанные брони и аренды по заявкам: Map(id заявки → [..], старые первыми) */
export function linksByRequest() {
  const out = new Map();
  for (const l of q.linked.all()) {
    if (!out.has(l.request_id)) out.set(l.request_id, []);
    out.get(l.request_id).push(view(l));
  }
  return out;
}

/** Вопросы «это бронь по заявке?» (совпало только имя): Map(id заявки → [..]) */
export function asksByRequest() {
  const out = new Map();
  for (const l of q.asks.all()) {
    if (!out.has(l.request_id)) out.set(l.request_id, []);
    out.get(l.request_id).push(view(l));
  }
  return out;
}

/* ------------------------------------------------------------ Привязать */

const what = (c) => [c.model, c.plate ? `#${c.plate}` : '', `${dm(c.from)}–${dm(c.to)}`].filter(Boolean).join(' · ');

function save(requestId, c, state, how, by) {
  q.add.run(Number(requestId), c.ref, c.kind, c.plate || null, c.model || null, c.from || null, c.to || null, c.name || null, state, how,
    by?.email || null, by ? String(by.name || by.email || '').slice(0, 80) : null, nowIso());
}

/** Привязать бронь или аренду к заявке (руками, ответом «Да» или сам — по телефону или нику) */
export function linkRequest(requestId, c, how, by) {
  const other = q.byRef.all(c.ref).find((l) => l.request_id !== Number(requestId));
  if (other) throw new HttpError(409, 'linked_elsewhere', `#${other.request_id}`);
  save(requestId, c, 'linked', how, by);
  q.note.run(Number(requestId), nowIso(), by?.email || null, by ? String(by.name || by.email || '').slice(0, 80) : '@auto', 'link', `${c.kind}|${what(c)}|${how}`);
  console.log(`Request #${requestId}: linked ${c.ref} (${c.kind}, ${how}) by ${by?.email || 'auto'}`);
}

/** Отвязать (Аналитик отменяет свою привязку): больше сам не привяжет — ссылка помечена «нет» */
export function unlinkRequest(requestId, ref, by) {
  const cur = q.one.get(Number(requestId), ref);
  if (!cur || cur.state !== 'linked') return false;
  save(requestId, { ref, kind: cur.kind, plate: cur.plate, model: cur.model, from: cur.date_from, to: cur.date_to, name: cur.client }, 'no', 'off', by);
  q.note.run(Number(requestId), nowIso(), by?.email || null, by ? String(by.name || by.email || '').slice(0, 80) : '@auto', 'unlink',
    `${cur.kind}|${what({ ...cur, from: cur.date_from, to: cur.date_to })}`);
  return true;
}

/** Состояние ссылки заявки на бронь или аренду: 'linked' | 'ask' | 'no' | null */
export const linkState = (requestId, ref) => q.one.get(Number(requestId), ref)?.state || null;

/** Все ссылки (Аналитику: что уже привязано, о чём спрашивали) */
export const allLinks = () => q.seen.all();

/** Открытые заявки клиентов за 45 дней (как в обходе) */
export const openRequests = (now = Date.now()) => q.open.all(new Date(now - OPEN_BACK_MS).toISOString());

/* ------------------------------------------------------------ Обход */

/**
 * Отчёт, к которому привязана заявка, отозвали или он повтор другого («прислали заново с верными датами»): связь
 * убираем, у повтора — переводим на сам отчёт. Вернут отчёт — обход привяжет снова
 */
function dropWithdrawn() {
  for (const l of q.withdrawn.all()) {
    const first = l.repeat_of ? `group:${l.repeat_of}` : null;
    if (first && !q.one.get(l.request_id, first)) { q.moveRef.run(first, l.id); continue; }
    q.drop.run(l.id);
    console.log(`Request #${l.request_id}: link to a ${first ? 'repeated' : 'withdrawn'} report ${l.ref} removed`);
  }
}

/**
 * Свежие брони и аренды → открытые заявки: телефон или ник — привязать; только имя — спросить ведущего.
 * Первый запуск смотрит два последних дня
 */
export async function scanRequestLinks(now = Date.now()) {
  let since = db.getSetting('request_links_since');
  if (!since) {
    since = new Date(now - 2 * DAY_MS).toISOString();
    db.setSetting('request_links_since', since);
  }
  dropWithdrawn();
  const open = q.open.all(new Date(now - OPEN_BACK_MS).toISOString());
  // Бронь или аренда — в любой момент после создания заявки (решение 22.12), а не только за последние 2 недели
  const list = await candidates(Math.min(Math.max(Date.parse(since), now - SCAN_BACK_MS), scanSince(open, now)), now);
  await followWsLinks(list, now).catch((err) => console.error('Request links: Avtoprokat follow failed:', err.message));
  if (!list.length) return { linked: 0, asked: 0 };
  const seen = q.seen.all();
  const taken = new Set(seen.filter((s) => s.state === 'linked').map((s) => s.ref));
  const tried = new Set(seen.map((s) => `${s.request_id}|${s.ref}`));
  let linked = 0;
  let asked = 0;
  for (const c of list) {
    if (c.owner || taken.has(c.ref)) continue;
    // Заявка — до брони (клиент сначала писал, потом пришёл): не позже суток после неё
    const fit = open.filter((r) => Date.parse(r.created_at) <= Date.parse(c.at) + DAY_MS && !tried.has(`${r.id}|${c.ref}`))
      .map((r) => ({ r, how: matchOf(c, r) })).filter((x) => x.how);
    const sure = fit.filter((x) => x.how !== 'name');
    if (sure.length === 1) {
      try { linkRequest(sure[0].r.id, c, sure[0].how, null); linked += 1; taken.add(c.ref); } catch (err) { console.error(`Request link ${c.ref}:`, err.message); }
      continue;
    }
    if (sure.length || fit.length !== 1) continue;   // два клиента с тем же номером или именем — не гадаем
    save(fit[0].r.id, c, 'ask', 'name', null);
    tried.add(`${fit[0].r.id}|${c.ref}`);
    asked += 1;
    console.log(`Request #${fit[0].r.id}: is ${c.ref} its ${c.kind}? Only the name matches — asking the lead`);
  }
  return { linked, asked };
}

/**
 * Заявка привязана к брони, которая была только в Автопрокате («ws:…»). Её перенесли в портал или отчётом
 * в группу — ссылка переходит на эту бронь или аренду (тот же госномер, даты пересекаются). Бронь из
 * Автопроката пропала до начала, а в портале её нет — отменили: ссылка снимается, заявка снова «В работе»
 */
async function followWsLinks(list, now = Date.now()) {
  const wsLinks = q.linked.all().filter((l) => String(l.ref).startsWith('ws:'));
  if (!wsLinks.length) return 0;
  const raw = getWsSnapshotRaw();
  if (!raw || now - (Date.parse(raw.updatedAt || '') || 0) > 3 * 3600 * 1000) return 0;     // снимок старый — не гадаем
  const live = new Set((await wsCandidates(now)).map((c) => c.ref));
  const taken = new Set(q.linked.all().map((l) => l.ref));
  let moved = 0;
  for (const l of wsLinks) {
    if (live.has(l.ref)) continue;
    const key = plateKey(l.plate);
    const next = list.find((c) => !c.owner && !taken.has(c.ref) && plateKey(c.plate) === key && c.from && l.date_from
      && c.from <= (l.date_to || l.date_from) && (c.to || c.from) >= l.date_from);
    if (next) {
      save(l.request_id, { ref: l.ref, kind: l.kind, plate: l.plate, model: l.model, from: l.date_from, to: l.date_to, name: l.client }, 'no', 'moved', null);
      try { linkRequest(l.request_id, next, 'ws_moved', null); taken.add(next.ref); moved += 1; } catch (err) { console.error(`Request link ${next.ref}:`, err.message); }
      continue;
    }
    // Начало ещё впереди, а брони нет ни в Автопрокате, ни в портале — отменили
    if (l.date_from && l.date_from > new Date(now + 7 * 3600 * 1000).toISOString().slice(0, 10)) {
      unlinkRequest(l.request_id, l.ref, null);
      console.log(`Request #${l.request_id}: Avtoprokat booking ${l.ref} is gone — link removed`);
    }
  }
  return moved;
}

/**
 * Проверить одну заявку (перед архивом «даты прошли» и когда клиент пишет «уже взял»): есть ли бронь или
 * аренда этого клиента после создания заявки. Телефон или ник — привязать; одна бронь той же модели на те
 * же даты (без другой подходящей заявки) — привязать; иначе — ничего. → { linked: ссылка | null, how }
 */
export async function recheckRequest(requestId, now = Date.now()) {
  const r = q.request.get(Number(requestId));
  if (!r || r.archived_at || r.merged_into || !['new', 'taken'].includes(r.status)) return { linked: null, how: null };
  const have = q.linked.all().find((l) => l.request_id === r.id);
  if (have) return { linked: view(have), how: have.how };
  const open = q.open.all(new Date(now - OPEN_BACK_MS).toISOString());
  const list = (await allCandidates(scanSince([r], now), now)).filter((c) => !c.owner && Date.parse(r.created_at) <= Date.parse(c.at) + DAY_MS);
  const taken = new Set(q.linked.all().map((l) => l.ref));
  const refused = new Set(q.seen.all().filter((l) => l.state === 'no' && l.request_id === r.id).map((l) => l.ref));
  const free = list.filter((c) => !taken.has(c.ref) && !refused.has(c.ref));
  const pick = (c, how) => {
    linkRequest(r.id, c, how, null);
    return { linked: view({ ...c, date_from: c.from, date_to: c.to, client: c.name, how, by_name: null, at: nowIso() }), how };
  };
  // Телефон или ник: последняя такая бронь или аренда (аренда главнее брони)
  // У клиента есть ещё заявка, и сделка подходит ей больше (другие даты, машина вместо мото) — не забираем
  const hers = (c) => open.some((x) => x.id !== r.id && ['phone', 'nick'].includes(matchOf(c, x)) && fitScore(c, x) > fitScore(c, r));
  const sure = free.filter((c) => ['phone', 'nick'].includes(matchOf(c, r)) && !hers(c));
  if (sure.length) {
    const best = sure.filter((c) => c.kind === 'rent').at(-1) || sure.at(-1);
    return pick(best, matchOf(best, r));
  }
  // Модель и даты: ровно одна такая бронь, и к ней не подходит другая открытая заявка
  if (!r.model || !r.date_from || !r.date_to) return { linked: null, how: null };
  const key = modelKey(r.model);
  const near = free.filter((c) => c.from && modelKey(c.model) === key && c.from <= r.date_to && (c.to || c.from) >= r.date_from);
  if (near.length !== 1) return { linked: null, how: null };
  const c = near[0];
  const rivals = open.filter((x) => x.id !== r.id && x.model && modelKey(x.model) === key && x.date_from && x.date_from <= (c.to || c.from) && x.date_to >= c.from);
  return rivals.length ? { linked: null, how: null } : pick(c, 'model_dates');
}

let timer = null;
export function startRequestLinks() {
  if (timer) return;
  // Нашлась аренда — другие заявки клиента на те же даты объединяем с этой (clientRequests.js)
  const run = () => scanRequestLinks().then(() => import('./clientRequests.js')).then((m) => m.mergeClientRequests())
    .catch((err) => console.error('Request links scan failed:', err.message));
  setTimeout(run, 100 * 1000).unref();
  timer = setInterval(run, 2 * 60 * 1000);
  timer.unref();
}

/* --------------------------------------------------- ⚠ отдела продаж */

/**
 * ⚠ (отдел продаж): «это бронь по заявке?» и заявка на «Бронь» / «Аренда» без техники дольше 2 рабочих часов.
 * deals — [{ r, d }] (этап и сделка каждой открытой заявки)
 */
export function requestLinkProblems(tx, deals, now = Date.now()) {
  const out = [];
  for (const { r, d } of deals) {
    const who = `#${r.id}${r.client_name ? ` · ${r.client_name}` : ''}`;
    for (const a of d.asks || []) {
      out.push({ dept: 'sales', group: 'requests', code: 'req_link_ask', req: r.id, level: 'warning', target: { tab: 'requests' },
        title: tx.t('reqLinkAsk.title', { what: who }),
        detail: tx.t('reqLinkAsk.detail', { car: what({ ...a, model: a.vehicle }), client: a.client || '—', lead: r.taken_by_name || '—' }) });
    }
    if (d.unlinked && d.stageAt) {
      const min = workingMinutes(Date.parse(d.stageAt), now);
      if (min < UNLINKED_MIN) continue;
      out.push({ dept: 'sales', group: 'requests', code: 'req_unlinked', req: r.id, level: 'warning', target: { tab: 'requests' },
        title: tx.t('reqUnlinked.title', { what: who }),
        detail: tx.t('reqUnlinked.detail', { stage: tx.t(`stage.${d.stage}`), lead: r.taken_by_name || '—', h: Math.floor(min / 60) }) });
    }
  }
  return out;
}

/* ------------------------------------------------------------- API */

function requestOr404(id) {
  const r = q.request.get(Number(id) || 0);
  if (!r || r.channel === 'test') throw new HttpError(404, 'not_found');
  return r;
}

const isMine = (r, staff) => r.taken_by_id === `portal:${staff.email}` || (Boolean(staff.name) && r.taken_by_name === staff.name);
const mayLink = (r, staff) => isOwnerOrAdmin(staff) || isMine(r, staff) || (r.status === 'new' && can(staff, 'requests.view'));

/** GET /api/staff/requests/links?id= — свежие брони и аренды для «Уже оформлено» (совпавшие с клиентом — первыми) */
export async function requestLinksRoute(staff, req, res, url) {
  const r = requestOr404(url.searchParams.get('id'));
  if (!can(staff, 'requests.view') && !isOwnerOrAdmin(staff)) throw new HttpError(403, 'no_section_access');
  const now = Date.now();
  const today = new Date(now + 7 * 3600000).toISOString().slice(0, 10);
  const taken = new Map(q.linked.all().map((l) => [l.ref, l.request_id]));
  const list = (await candidates(now - PICK_BACK_MS, now))
    .filter((c) => (!c.owner || c.owner === r.id) && (!taken.has(c.ref) || taken.get(c.ref) === r.id))
    // Брони — те, что ещё впереди или идут; аренды — за последние 30 дней
    .filter((c) => c.kind === 'rent' || !c.to || c.to >= today)
    .map((c) => ({ ref: c.ref, kind: c.kind, plate: c.plate, vehicle: c.model, from: c.from, to: c.to, client: c.name, at: c.at, by: c.by,
      src: c.ref.startsWith('group:') ? 'group' : 'portal', match: matchOf(c, r), linked: taken.get(c.ref) === r.id }))
    .sort((a, b) => (Boolean(b.match) - Boolean(a.match)) || (Date.parse(b.at) - Date.parse(a.at)))
    .slice(0, 40);
  sendJson(res, 200, { id: r.id, model: r.model || '', list });
}

/**
 * POST /api/staff/requests/link { id, ref } — привязать («Уже оформлено»);
 * { id, ref, answer: 'yes'|'no' } — ответ на вопрос «это бронь по заявке?»; { id, ref, off: true } — отвязать
 */
export async function requestLinkSave(staff, req, res) {
  const body = await readJson(req, 8 * 1024);
  let r = requestOr404(body.id);
  if (!mayLink(r, staff)) throw new HttpError(403, 'not_yours');
  // Номер сообщения WhatsApp — буквы и цифры («group:3EB0…»), событие портала — число
  const ref = String(body.ref || '').slice(0, 100);
  if (!/^(group:[\w.-]{1,90}|portal:\d+)$/.test(ref)) throw new HttpError(400, 'bad_ref');
  const by = { email: staff.email, name: staff.name || staff.email };
  const cur = q.one.get(r.id, ref);
  if (body.off || body.answer === 'no') {
    if (!cur) throw new HttpError(404, 'not_found');
    save(r.id, { ref, kind: cur.kind, plate: cur.plate, model: cur.model, from: cur.date_from, to: cur.date_to, name: cur.client }, 'no', body.off ? 'off' : 'answer', by);
    if (cur.state === 'linked') q.note.run(r.id, nowIso(), staff.email, by.name, 'unlink', `${cur.kind}|${what({ ...cur, from: cur.date_from, to: cur.date_to })}`);
    return sendJson(res, 200, { ok: true });
  }
  const c = (await candidates(Date.now() - 2 * PICK_BACK_MS)).find((x) => x.ref === ref);
  if (!c) throw new HttpError(404, 'not_found');
  if (c.owner && c.owner !== r.id) throw new HttpError(409, 'linked_elsewhere', `#${c.owner}`);
  // Новую заявку, к которой привязали бронь, — сначала взять (в группы уйдёт «взял(а)»)
  if (r.status === 'new') {
    const { takeFromPortal, WorkError } = await import('./requestWork.js');
    try { r = await takeFromPortal(r.id, staff); } catch (err) {
      if (err instanceof WorkError && err.code === 'already_taken') throw new HttpError(409, 'already_taken');
      throw err;
    }
  }
  linkRequest(r.id, c, body.answer === 'yes' ? 'name' : 'manual', by);
  sendJson(res, 200, { ok: true });
}
