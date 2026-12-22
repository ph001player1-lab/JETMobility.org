/**
 * Бронь «от агента» (решение владельца 11.12).
 *
 * Отметка висит на брони (или выдаче) — ref: «group:<id сообщения>» (отчёт рабочей группы),
 * «portal:<id>» (бронь портала), «op:<id>» (операция брони). Состояния:
 *  set  — агент записан: к брони заводится заявка с меткой его источника (как у брони из кабинета),
 *         и аренда по этой брони (та же машина, те же даты) идёт агенту, даже если в отчёте о выдаче
 *         другой номер клиента (crm.js → requestRentals). Комиссия — как раньше: после возврата, с аренды;
 *  ask  — в отчёте «Agent» без имени (или имя не нашли): портал спрашивает автора отчёта (push, Telegram),
 *         админа (Telegram), отдел продаж (▲ в «Обзоре») и группу (бот отвечает на отчёт «Which agent?»);
 *  none — «не агент» или отметку сняли.
 *
 * Сам находит агента (Б): строка «Agent: имя» — по имени в «Доступах» или источнику «Маркетинга»;
 * номер в «Contact» — WhatsApp агента из «Доступов». Бронь, которую агент сделал сам в портале, —
 * отмечена сразу (operations.js).
 *
 * Ставят отметку менеджеры, владелец и админ; снимают и меняют — владелец и админ.
 */
import * as db from './db.js';
import { nowIso, DAY_MS, escapeHtml } from './util.js';
import { HttpError } from './http.js';
import { roleOf, can, canFixDeals } from './roles.js';
import { activeStaff } from './access.js';
import { sourceById, agentCodes } from './marketing.js';
import { phonesOf } from './staffNames.js';
import { tail9 } from './agentClients.js';
import { linkRequest, linkState } from './requestLinks.js';

const q = {
  byRef: db.raw.prepare('SELECT * FROM agent_marks WHERE ref = ?'),
  asks: db.raw.prepare("SELECT * FROM agent_marks WHERE state = 'ask' ORDER BY report_at DESC, id DESC LIMIT 100"),
  set: db.raw.prepare("SELECT * FROM agent_marks WHERE state = 'set' AND request_id IS NOT NULL"),
  insert: db.raw.prepare(`INSERT INTO agent_marks (ref, kind, state, plates, model, date_from, date_to, contact, client_name, report_at,
    author, author_name, hint, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  toSet: db.raw.prepare(`UPDATE agent_marks SET state = 'set', source_id = ?, agent_email = ?, agent_name = ?, request_id = ?, request_made = ?,
    how = ?, set_by_email = ?, set_by_name = ?, set_at = ?, updated_at = ? WHERE id = ?`),
  toNone: db.raw.prepare(`UPDATE agent_marks SET state = 'none', how = ?, set_by_email = ?, set_by_name = ?, set_at = ?, updated_at = ? WHERE id = ?`),
  asked: db.raw.prepare('UPDATE agent_marks SET ask_wa_id = ?, asked_at = ?, updated_at = ? WHERE id = ?'),
  // В отчёте могло не быть госномера или дат — карточка брони их знает
  refresh: db.raw.prepare(`UPDATE agent_marks SET plates = COALESCE(NULLIF(?, ''), plates), model = COALESCE(?, model), date_from = COALESCE(?, date_from),
    date_to = COALESCE(?, date_to), contact = COALESCE(?, contact), client_name = COALESCE(?, client_name) WHERE id = ?`),
  reports: db.raw.prepare(`SELECT id, ts, kind, author, author_name, text, data FROM wa_messages
    WHERE kind IN ('booking', 'issue') AND status != 'ignored' AND ts >= ? ORDER BY ts`),
  replies: db.raw.prepare(`SELECT id, ts, author, author_name, text FROM wa_messages
    WHERE (quoted_id = ? OR quoted_id = ?) AND ts > ? ORDER BY ts`),
  openOfSource: db.raw.prepare(`SELECT * FROM requests WHERE source_ref IN (SELECT value FROM json_each(?)) AND status IN ('new', 'taken') AND merged_into IS NULL
    AND (kind IS NULL OR kind != 'question') ORDER BY id DESC LIMIT 200`),
  unlinkRequest: db.raw.prepare(`UPDATE requests SET source_ref = NULL, comment = TRIM(COALESCE(comment, '') || char(10) || ?)
    WHERE id = ? AND source_ref = ?`),
  dropAccruals: db.raw.prepare('DELETE FROM agent_commissions WHERE request_id = ? AND source_id = ?'),
  reportText: db.raw.prepare('SELECT text FROM wa_messages WHERE id = ?')
};

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const dm = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : '…');
const datesOf = (m) => `${dm(m.date_from)}–${dm(m.date_to)}`;
const whatOf = (m) => [m.model, m.plates ? `#${String(m.plates).split(',')[0]}` : ''].filter(Boolean).join(' ') || '—';

/* --------------------------------------------------------------- Права */

const isBoss = (staff) => ['admin', 'owner'].includes(roleOf(staff)) || can(staff, 'access.admin');
/** Поставить отметку (или ответить «какой агент?»): менеджеры, владелец, админ */
export const canSetAgent = (staff) => Boolean(staff) && (isBoss(staff) || canFixDeals(staff));
/** Снять или поменять поставленную: владелец и админ */
export const canRemoveAgent = (staff) => Boolean(staff) && isBoss(staff);

/* -------------------------------------------------------------- Агенты */

/** Агенты с кабинетом (источник в «Маркетинге»): { id, email, name, source, sourceId, sourceCode, phones, telegramId } */
export function agentsList() {
  const out = [];
  for (const s of activeStaff()) {
    const src = s.sourceId ? sourceById(s.sourceId) : null;
    if (!src) continue;
    out.push({ id: s.id, email: s.email, name: s.name || s.email, sourceId: src.id, source: src.name, sourceCode: src.code,
      phones: phonesOf(s.whatsapp), telegramId: s.telegramId || '' });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// Имена латиницей и кириллицей сравниваем через латиницу: «Мира» = «Mira»
const CYR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
  п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
const STOP = new Set(['agent', 'agents', 'portal', 'booking', 'booked', 'from', 'via', 'the', 'and', 'for', 'contact', 'customer', 'client']);
const wordsOf = (s) => String(s || '').toLowerCase().replace(/[а-яё]/g, (c) => CYR[c] ?? c).replace(/[^a-z0-9]+/g, ' ')
  .split(' ').filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w));

/** Агенты, чьё имя (или источник) есть в тексте: «Mira», «Agent Мира», «by Mira S.» */
export function agentsByName(text, agents = agentsList()) {
  const hint = wordsOf(text);
  if (!hint.length) return [];
  return agents.filter((a) => {
    const own = [...new Set([...wordsOf(a.name), ...wordsOf(a.source)])];
    return hint.some((h) => own.some((w) => w === h || (h.length >= 4 && w.length >= 4 && (w.startsWith(h) || h.startsWith(w)))));
  });
}

/** Агент по номеру из отчёта (WhatsApp в «Доступах») */
export function agentByPhone(phone, agents = agentsList()) {
  const t = tail9(phone);
  if (!t) return null;
  const hits = agents.filter((a) => a.phones.some((p) => tail9(p) === t));
  return hits.length === 1 ? hits[0] : null;
}

/* ------------------------------------------------- Что написано в отчёте */

// «Agent», «Agent: Mira», «via agent Mira», «Агент — Мира»; «(portal)» — отчёт самого портала
const AGENT_RE = /(?:^|[^\p{L}])(?:agent|агент)(?![\p{L}])[^\S\n]*[:\-–—.]?[^\S\n]*([^\n]*)/iu;

/** Что про агента в тексте отчёта: null — ничего; { hint } — слово «агент» и то, что после него */
export function agentMention(text) {
  const m = AGENT_RE.exec(String(text || ''));
  if (!m) return null;
  const hint = m[1].replace(/\(portal\)/ig, '').replace(/@\d+/g, '').replace(/\+?\d[\d\s-]{6,}\d/g, '')
    .replace(/[.,;:!?)(\-–—]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  return { hint };
}

/**
 * Решение по отчёту: { agent, how } — агент найден; { ask: true, hint } — спросить; null — не про агента.
 * Номер в «Contact» — агента (Б) даже без слова «агент»
 */
export function detectAgent(text, contact, agents = agentsList()) {
  const byPhone = contact ? agentByPhone(contact, agents) : null;
  if (byPhone) return { agent: byPhone, how: 'phone' };
  const mention = agentMention(text);
  if (!mention) return null;
  const hits = mention.hint ? agentsByName(mention.hint, agents) : [];
  if (hits.length === 1) return { agent: hits[0], how: 'name' };
  return { ask: true, hint: mention.hint };
}

/** Бронь или выдача из отчёта группы — что нужно отметке */
export function infoOfReport(row) {
  const d = parse(row.data, {}) || {};
  const plates = (d.plates || []).map((p) => p.plate).filter(Boolean);
  return {
    ref: `group:${row.id}`, kind: row.kind === 'issue' ? 'issue' : 'booking', plates, model: d.plates?.[0]?.model || null,
    from: d.fields?.from || null, to: d.fields?.to || null, contact: d.fields?.contact || null, clientName: null,
    reportAt: row.ts, author: row.author || null, authorName: row.author_name || null
  };
}

/* ------------------------------------------------------------ Отметка */

let dealResolver = () => null;
/** deals.js: номер карточки по ref — ссылка «открыть бронь» в push и «Обзоре» */
export const setDealResolver = (fn) => { dealResolver = fn; };

const markRow = (ref) => q.byRef.get(ref) || null;

function ensureRow(info, state, hint = null) {
  const now = nowIso();
  q.insert.run(info.ref, info.kind || 'booking', state, (info.plates || []).join(','), info.model || null, info.from || null, info.to || null,
    info.contact || null, info.clientName || null, info.reportAt || now, info.author || null, info.authorName || null, hint, now, now);
  return markRow(info.ref);
}

/** Заявка с меткой агента к брони: открытая этого клиента от его источника — она; нет — новая, «взята» агентом */
/** Госномер для сравнения — только цифры (как plateKey в fleet.js) */
const plateDigits = (p) => String(p || '').replace(/\D/g, '');

/**
 * Та же сделка уже записана на этого агента: повторный отчёт о брони (та же машина, те же даты) или
 * выдача по его брони (машина та же, начало — в днях брони, ±3 дня). Заявка — та, что у первой отметки
 * (если её объединили — главная). Иначе одна бронь давала агенту по заявке на каждый отчёт
 */
export function sameDealRequest(info, sourceId, marks = q.set.all()) {
  const plates = new Set((info.plates || []).map(plateDigits).filter(Boolean));
  if (!plates.size || !info.from) return null;
  const at = Date.parse(`${info.from}T00:00:00Z`);
  const hits = marks.filter((m) => m.ref !== info.ref && Number(m.source_id) === Number(sourceId) && m.request_id && m.date_from
    && String(m.plates || '').split(',').some((p) => plates.has(plateDigits(p)))
    && at >= Date.parse(`${m.date_from}T00:00:00Z`) - 3 * DAY_MS && at < Date.parse(`${m.date_to || m.date_from}T00:00:00Z`) + DAY_MS)
    .sort((x, y) => x.id - y.id);
  for (const m of hits) {
    let r = db.getRequest(m.request_id);
    for (let i = 0; r?.merged_into && i < 5; i++) r = db.getRequest(r.merged_into);
    if (r && !r.merged_into) return r.id;
  }
  return null;
}

function requestFor(info, agent, by) {
  const same = sameDealRequest(info, agent.sourceId);
  if (same) return { id: same, made: 0 };
  const ownPhone = info.contact && agent.phones.some((p) => tail9(p) === tail9(info.contact));
  const phone = info.contact && !ownPhone ? String(info.contact).slice(0, 30) : null;
  const t = tail9(phone);
  const open = t ? q.openOfSource.all(agentCodes(agent.sourceCode)).find((r) => tail9(r.client_phone) === t) : null;
  if (open) return { id: open.id, made: 0 };
  const what = [info.model, info.plates?.[0] ? `#${info.plates[0]}` : ''].filter(Boolean).join(' ');
  const request = db.createRequest({
    channel: 'agent', clientName: (info.clientName || what || 'Booking').slice(0, 80), clientPhone: phone,
    model: info.model || null, dateFrom: info.from || null, dateTo: info.to || null,
    comment: `🤝 ${agent.name} (${agent.source}) — ${info.kind === 'issue' ? 'аренда' : 'бронь'} ${what}, ${dm(info.from)}–${dm(info.to)}; отметил(а) ${by.name || '—'}`,
    sourceRef: agent.sourceCode
  });
  db.takeRequest(request.id, `portal:${agent.email}`, agent.name);
  return { id: request.id, made: 1 };
}

/**
 * Заявка отметки ↔ эта бронь или аренда (requestLinks.js, решение владельца 22.12): этап заявки идёт по ней
 * («Бронь», «В аренде», «Завершена»), «Дата выдачи прошла, брони нет» не висит. Ссылка точная — та бронь
 * или выдача, на которой стоит отметка, поэтому правило обхода «заявка не позже суток после брони» здесь
 * не нужно (заявку отметка часто заводит через дни после отчёта). Бронь агента из портала («op:») — уже
 * заявки по форме брони. Ссылку сняли руками («нет») или она у другой заявки — не трогаем
 */
export function linkMarkRequest(mark, by = null) {
  const requestId = Number(mark?.request_id) || 0;
  if (!requestId || mark.state !== 'set' || !/^(group|portal):/.test(mark.ref || '')) return false;
  const state = linkState(requestId, mark.ref);
  if (state === 'linked' || state === 'no') return false;
  try {
    linkRequest(requestId, {
      ref: mark.ref, kind: mark.kind === 'issue' ? 'rent' : 'booking', plate: String(mark.plates || '').split(',')[0] || '',
      model: mark.model || '', from: mark.date_from || null, to: mark.date_to || null, name: mark.client_name || ''
    }, 'agent', by);
    return true;
  } catch (err) {
    if (err.status !== 409) console.error(`Agent mark ${mark.ref}: request #${requestId} not linked:`, err.message);
    return false;
  }
}

/** Сняли агента с брони: заявку, которую завела отметка, отвязать от источника; начисления по ней — убрать */
function unlink(mark, byName) {
  if (!mark.request_made || !mark.request_id) return;
  // К той же заявке привязан ещё отчёт этого агента (повтор брони, выдача) — заявка остаётся его
  if (q.set.all().some((m) => m.id !== mark.id && m.request_id === mark.request_id && Number(m.source_id) === Number(mark.source_id))) return;
  const src = sourceById(mark.source_id);
  if (!src) return;
  q.unlinkRequest.run(`🤝 отметка агента снята (${byName || '—'})`, mark.request_id, src.code);
  q.dropAccruals.run(mark.request_id, mark.source_id);
}

/**
 * Записать бронь на агента. by — { email, name } кто отметил; how — manual | portal | name | phone | answer | group.
 * request — готовая заявка (бронь агента из портала): { id, made }
 */
export function setMark(info, agent, by, how, request = null) {
  if (!agent?.sourceId) throw new HttpError(400, 'no_cabinet');
  let prev = markRow(info.ref) || ensureRow(info, 'none');
  q.refresh.run((info.plates || []).filter(Boolean).join(','), info.model || null, info.from || null, info.to || null,
    info.contact || null, info.clientName || null, prev.id);
  prev = markRow(info.ref);
  if (prev.state === 'set' && Number(prev.source_id) === Number(agent.sourceId)) return prev;
  if (prev.state === 'set') unlink(prev, by.name);
  const r = request || requestFor(info, agent, by);
  const now = nowIso();
  q.toSet.run(agent.sourceId, agent.email || null, agent.name, r.id || null, r.made ? 1 : 0, how, by.email || null, by.name || null, now, now, prev.id);
  const mark = markRow(info.ref);
  console.log(`Agent mark ${info.ref}: ${agent.email || agent.name} (${how}, by ${by.email || by.name || '—'}), request #${r.id}`);
  linkMarkRequest(mark, by.email || by.name ? by : null);
  tellAgent(agent, mark, 'marked').catch(() => null);
  if (prev.state === 'set') tellAgent({ email: prev.agent_email, name: prev.agent_name }, prev, 'unmarked').catch(() => null);
  if (prev.ask_wa_id) groupConfirm(prev, `✅ Agent: ${agent.name}`).catch(() => null);
  return mark;
}

/** «Не агент» на вопрос или «Снять» у поставленной отметки */
export function clearMark(ref, by, how = 'removed') {
  const prev = markRow(ref);
  if (!prev || prev.state === 'none') return prev;
  if (prev.state === 'set') unlink(prev, by.name);
  const now = nowIso();
  q.toNone.run(how, by.email || null, by.name || null, now, now, prev.id);
  console.log(`Agent mark ${ref}: cleared (${how}, by ${by.email || by.name || '—'})`);
  if (prev.state === 'set') tellAgent({ email: prev.agent_email, name: prev.agent_name }, prev, 'unmarked').catch(() => null);
  if (prev.state === 'ask' && prev.ask_wa_id) groupConfirm(prev, '✅ No agent — noted').catch(() => null);
  return markRow(ref);
}

/** «Отменить» отметку Аналитика: агента снять, вопрос «какой агент?» — снова открыт */
export function reaskMark(ref, by) {
  const prev = markRow(ref);
  if (!prev) return null;
  if (prev.state === 'set') unlink(prev, by.name);
  db.raw.prepare("UPDATE agent_marks SET state = 'ask', how = NULL, set_by_email = NULL, set_by_name = NULL, set_at = NULL, updated_at = ? WHERE id = ?")
    .run(nowIso(), prev.id);
  console.log(`Agent mark ${ref}: back to «ask» (undo by ${by.email || by.name || '—'})`);
  return markRow(ref);
}

/** Бронь агента из портала (он сам в «＋ Операция») — отметка сразу */
export function markOwnBooking({ opId, plate, model, from, to, contact, clientName, requestId, made }, staff) {
  const agent = agentsList().find((a) => Number(a.id) === Number(staff?.staffId ?? staff?.id));
  if (!agent || !opId) return null;
  return setMark({ ref: `op:${opId}`, kind: 'booking', plates: plate ? [plate] : [], model, from, to, contact, clientName },
    agent, { email: staff.email, name: staff.name || staff.email }, 'portal', requestId ? { id: requestId, made: made ? 1 : 0 } : null);
}

/* ---------------------------------------------------- Для карточки брони */

/** Ссылки карточки: операция брони, затем её источник (бронь портала или отчёт группы) */
export function refsOf(part) {
  if (!part) return [];
  return [part.opId ? `op:${part.opId}` : null, part.src && part.ref != null ? `${part.src}:${part.ref}` : null].filter(Boolean);
}

/** Отметка карточки по её ссылкам (первая, что есть) */
export function markOf(refs) {
  for (const ref of refs) {
    const m = markRow(ref);
    if (m) return m;
  }
  return null;
}

/** Для карточки брони: { state, name, how, by, at, hint, ref, canSet, canRemove, agents } */
export function cardAgent(refs, staff) {
  if (!refs.length) return null;
  const m = markOf(refs);
  const set = canSetAgent(staff);
  const remove = canRemoveAgent(staff);
  const state = m?.state || 'none';
  const editable = state === 'set' ? remove : set;
  return {
    state, ref: m?.ref || refs[refs.length - 1],
    name: state === 'set' ? m.agent_name : null, how: m?.how || null, by: m?.set_by_name || null, at: m?.set_at || null,
    hint: state === 'ask' ? m.hint || '' : null, request: state === 'set' ? m.request_id : null,
    canSet: set, canRemove: remove,
    agents: editable ? agentsList().map((a) => ({ id: a.id, name: a.name, source: a.source })) : []
  };
}

/* ----------------------------------------------------- Аренды агента (CRM) */

/** Отметки «агент записан» — для crm.js: аренда по этой брони идёт его заявке */
export const setMarks = () => q.set.all();

/* ------------------------------------------------------------- Вопросы */

const ASK_GROUP_MAX_MS = 2 * 3600000;   // в группу спрашиваем только про свежий отчёт

/** Вопросы «какой агент?» — для «Обзора» и ⚠ (отдел продаж, ▲) */
export function agentAskProblems(tx) {
  return q.asks.all().map((m) => ({
    dept: 'sales', group: 'bookings', code: 'agent_ask', level: 'warning',
    target: { tab: 'fleet', q: String(m.plates || '').split(',')[0] || '', deal: dealResolver(m.ref) || undefined },
    title: tx.t('agentAsk.title', { car: whatOf(m) }),
    detail: tx.t(m.hint ? 'agentAsk.detailHint' : 'agentAsk.detail', { dates: datesOf(m), hint: m.hint || '', who: m.author_name || '—' })
  }));
}

const ASK_PUSH = {
  ru: { title: '🤝 Какой агент?', body: 'Бронь {what}, {dates}: в отчёте «Agent» — выберите агента в портале' },
  en: { title: '🤝 Which agent?', body: 'Booking {what}, {dates}: the report says «Agent» — pick the agent in the portal' },
  th: { title: '🤝 เอเจนต์คนไหน?', body: 'การจอง {what}, {dates}: ในรายงานเขียนว่า «Agent» — เลือกเอเจนต์ในพอร์ทัล' }
};
const fill = (s, v) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ''));

/** Сотрудник по номеру WhatsApp автора отчёта */
function staffOfAuthor(author) {
  const t = tail9(author);
  if (!t) return null;
  return activeStaff().find((s) => phonesOf(s.whatsapp).some((p) => tail9(p) === t)) || null;
}

/** Новый вопрос: автору (push + Telegram), админам (Telegram), в группу (бот отвечает на отчёт) */
async function askAround(mark, now) {
  const what = whatOf(mark);
  const dates = datesOf(mark);
  const deal = dealResolver(mark.ref);
  const url = deal ? `/?open=deal:${deal}` : '/?open=alerts';
  const author = staffOfAuthor(mark.author);
  const tg = await import('./telegram/api.js');
  if (author?.email) {
    const { pushToStaff } = await import('./push.js');
    pushToStaff(author.email, (lang) => {
      const t = ASK_PUSH[lang] || ASK_PUSH.en;
      return { title: t.title, body: fill(t.body, { what, dates }), tag: `agentask${mark.id}`, url };
    }).catch(() => null);
  }
  const line = `🤝 <b>Какой агент?</b> Бронь ${escapeHtml(what)}, ${dates}: в отчёте группы написано «Agent»${mark.hint ? ` (${escapeHtml(mark.hint)})` : ''}, а какой — не понятно.`
    + `\nВыберите агента в карточке брони в портале («Парк» → техника → бронь) или ответьте в группе на вопрос бота.`;
  // Автору — по-английски (менеджеры говорят по-английски), админам — по-русски
  const lineEn = `🤝 <b>Which agent?</b> Booking ${escapeHtml(what)}, ${dates}: the group report says «Agent»${mark.hint ? ` (${escapeHtml(mark.hint)})` : ''}, but not which one.`
    + '\nPick the agent in the booking card in the portal (Fleet → vehicle → booking) or reply in the group to the bot\'s question.';
  if (author?.telegramId && tg.telegramEnabled && roleOf({ role: author.roleId }) !== 'admin') {
    tg.sendMessage(author.telegramId, lineEn, { disable_web_page_preview: true }).catch(() => null);
  }
  const { notifyAdmins } = await import('./serverStats.js');
  notifyAdmins(`${line}${mark.author_name ? `\nОтчёт написал(а): ${escapeHtml(mark.author_name)}` : ''}`).catch(() => null);
  // Г: бот спрашивает в рабочей группе — ответом на сам отчёт (только про свежий)
  if (now - Date.parse(mark.report_at) > ASK_GROUP_MAX_MS) return;
  const { wabotSettings, wabotSend } = await import('./wabot.js');
  const group = wabotSettings().eventsGroup;
  if (!group) return;
  const names = agentsList().map((a) => a.name).slice(0, 12).join(', ');
  const text = [`🤝 ${what}, ${dates}: which agent made this ${mark.kind === 'issue' ? 'rental' : 'booking'}?`,
    'Reply to this message with the agent\'s name, or «no agent».', names ? `Agents: ${names}` : null, `[portal #agent${mark.id}]`].filter(Boolean).join('\n');
  const groupId = mark.ref.startsWith('group:') ? mark.ref.slice(6) : null;
  const quoted = groupId ? { id: groupId, participant: mark.author ? `${String(mark.author).replace(/\D/g, '')}@s.whatsapp.net` : undefined,
    text: String(q.reportText.get(groupId)?.text || '').slice(0, 300) } : null;
  try {
    const id = await wabotSend(group, text, quoted);
    if (id) q.asked.run(String(id), nowIso(), nowIso(), mark.id);
  } catch (err) {
    console.error(`Agent mark ${mark.ref}: question to the group failed:`, err.code || err.message);
  }
}

/** Ответ в группе на вопрос бота — после решения (в портале или в группе) */
async function groupConfirm(mark, text) {
  const { wabotSettings, wabotSend } = await import('./wabot.js');
  const group = wabotSettings().eventsGroup;
  if (!group || !mark.ask_wa_id) return;
  await wabotSend(group, `${text}\n[portal #agent${mark.id}]`, { id: mark.ask_wa_id, fromMe: true, text: '' });
}

async function tellAgent(agent, mark, key) {
  if (!agent?.email && !agent?.name) return;
  const staff = activeStaff().find((s) => (agent.email && s.email === agent.email));
  if (!staff) return;
  const { notifyAgent, agentText } = await import('./agent.js');
  const what = escapeHtml(whatOf(mark));
  const dates = datesOf(mark);
  await notifyAgent(staff, (lang) => ({
    text: agentText(lang, key, { what, dates }),
    subject: agentText(lang, key === 'marked' ? 'subjectMarked' : 'subjectUnmarked', { what: whatOf(mark) })
  }));
}

/* ------------------------------------------------------------ Обход */

const NO_AGENT_RE = /^\s*(no(t)?\s*(an\s+)?agent|without\s+agent|no|nope|direct|нет|не\s*агент|без\s*агента)\b/i;
const SCAN_BACK_MS = 14 * DAY_MS;

/**
 * Отчёты группы: агент в отчёте (имя или номер) — отметка; «Agent» без имени — вопрос.
 * Ответы в группе на вопрос бота — решение. Первый запуск смотрит только два последних дня
 */
export async function scanAgentReports(now = Date.now()) {
  let since = db.getSetting('agent_marks_since');
  if (!since) {
    since = new Date(now - 2 * DAY_MS).toISOString();
    db.setSetting('agent_marks_since', since);
  }
  const from = new Date(Math.max(Date.parse(since), now - SCAN_BACK_MS)).toISOString();
  const agents = agentsList();
  const bot = { email: null, name: 'WhatsApp' };
  for (const row of q.reports.all(from)) {
    if (String(row.text || '').includes('[portal ')) continue;
    const info = infoOfReport(row);
    const mark = markRow(info.ref);
    if (mark && mark.state !== 'ask') continue;
    const found = detectAgent(row.text, info.contact, agents);
    if (!found) continue;
    if (found.agent) {
      try { setMark(info, found.agent, { email: null, name: row.author_name || bot.name }, found.how); } catch (err) { console.error(`Agent mark ${info.ref}:`, err.message); }
      continue;
    }
    if (mark) continue;
    if (!agents.length) continue;   // агентов с кабинетом нет — спрашивать не о ком
    const created = ensureRow(info, 'ask', found.hint || null);
    console.log(`Agent mark ${info.ref}: «Agent» without a name — asking`);
    await askAround(created, now).catch((err) => console.error(`Agent mark ${info.ref}: ask failed:`, err.message));
  }
  // Ответы в группе на вопрос бота (или на сам отчёт после вопроса)
  for (const mark of q.asks.all()) {
    if (!mark.ask_wa_id) continue;
    const reportId = mark.ref.startsWith('group:') ? mark.ref.slice(6) : '';
    for (const reply of q.replies.all(mark.ask_wa_id, reportId || mark.ask_wa_id, mark.asked_at)) {
      const text = String(reply.text || '');
      if (!text.trim() || text.includes('[portal ')) continue;
      const by = { email: null, name: reply.author_name || (reply.author ? `+${reply.author}` : 'WhatsApp') };
      if (NO_AGENT_RE.test(text)) { clearMark(mark.ref, by, 'group'); break; }
      const hits = agentsByName(text, agents);
      if (hits.length === 1) {
        const info = { ref: mark.ref, kind: mark.kind, plates: String(mark.plates || '').split(',').filter(Boolean), model: mark.model,
          from: mark.date_from, to: mark.date_to, contact: mark.contact, clientName: mark.client_name };
        try { setMark(info, hits[0], by, 'group'); } catch (err) { console.error(`Agent mark ${mark.ref}:`, err.message); }
        break;
      }
    }
  }
}

let timer = null;
export function startAgentMarks() {
  const run = () => scanAgentReports().catch((err) => console.error('Agent marks scan failed:', err.message));
  setTimeout(run, 90 * 1000).unref();
  timer = setInterval(run, 2 * 60 * 1000);
  timer.unref();
}

