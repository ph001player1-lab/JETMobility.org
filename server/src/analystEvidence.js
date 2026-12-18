/**
 * ============================================================================
 * 🔎 Аналитик ⑦ — «основание» для решения (решение владельца 13.12)
 * ============================================================================
 * Во вкладке «🔎 Аналитик» у каждого вопроса («Ждут вашего ответа») и у строки пробного плана
 * («▸ Основание») — всё, что нужно, без перехода в другие вкладки:
 *  - портал и Автопрокат рядом: что стоит, с какого числа, кто внёс, когда меняли;
 *  - мини-календарь машины: две строки «Портал» и «Автопрокат», по 2 недели назад и вперёд (листается);
 *  - последние сообщения рабочей группы по машине (текст, фото); 📌 — то, на которое опирается портал;
 *  - договор или акт, из которого взято значение поля (открыть PDF);
 *  - деньги (шаг 2): строки отчёта бухгалтера за дни (приход по машине или расходы дня).
 * Только чтение, владелец и админ (как вся вкладка).
 * GET /api/staff/analyst/evidence?plate=&msg=&docs=&from=YYYY-MM-DD&accFrom=&accTo=&accKind=income|expense
 * ============================================================================
 */
import * as db from './db.js';
import { DAY_MS } from './util.js';
import { HttpError, sendJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { getPortalSnapshot, calendarSnapshot, plateKey } from './fleet.js';
import { getWsSnapshot, wsCompareOn } from './ws/sync.js';
import { can } from './roles.js';
import { accountantEvidence, isAccountant } from './analystMoney.js';
import { mediaSummary } from './journal/journal.js';

const BANGKOK_MS = 7 * 3600000;
export const SPAN_DAYS = 14;          // календарь: столько дней назад и вперёд от середины
const MSG_LIMIT = 4;                  // последних сообщений группы по машине
const TEXT_MAX = 1500;
const MEDIA_MAX = 8;
const LANE_KINDS = new Set(['rent', 'reserve', 'service']);

const q = {
  msgs: db.raw.prepare(`SELECT m.id, m.ts, m.author_name, m.text, m.kind, m.media_count, m.source
    FROM wa_messages m WHERE m.id IN (SELECT message_id FROM wa_message_plates WHERE plate = ? OR plate = ?)
      AND m.status != 'ignored' ORDER BY m.ts DESC LIMIT ?`),
  msg: db.raw.prepare('SELECT id, ts, author_name, text, kind, media_count, source FROM wa_messages WHERE id = ?'),
  wsState: db.raw.prepare('SELECT plate, updated_at FROM ws_car_state'),
  doc: db.raw.prepare('SELECT id, kind, number, contract_id, created_at FROM documents WHERE id = ?')
};

/** День по Бангкоку 'YYYY-MM-DD' */
const dayOf = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);
const dayStart = (day) => Date.parse(`${day}T00:00:00Z`) - BANGKOK_MS;
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

/** Когда в Автопрокате последний раз менялась эта машина */
function wsChangedAt(plate) {
  const key = plateKey(plate);
  let best = null;
  for (const r of q.wsState.all()) {
    if (plateKey(r.plate) === key && (!best || r.updated_at > best)) best = r.updated_at;
  }
  return best;
}

const clientName = (c) => (c && typeof c === 'object' ? String(c.name || '').trim() : String(c || '').trim()) || null;

/** Отрезок календаря в днях: { kind, from, to (последний день включительно), client, late } */
function laneItem(s, fromMs, toMs) {
  const a = Math.max(Date.parse(s.from), fromMs);
  const b = Math.min(Date.parse(s.to), toMs);
  if (!(b > a)) return null;
  return { kind: s.kind, from: dayOf(a), to: dayOf(b - 1), client: clientName(s.client), ...(s.late ? { late: true } : {}) };
}

/** Сообщение группы для показа: текст, автор, фото (номера фото — только тем, кому открыты фото группы) */
function messageView(m, staff, pinned, tag = null) {
  const ms = mediaSummary(m, can(staff, 'journal.private'), MEDIA_MAX);
  const text = String(m.text || '');
  return { id: m.id, ts: m.ts, author: m.author_name || '', kind: m.kind, text: text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX)}…` : text,
    media: ms.files, photos: ms.photos, videos: ms.videos, mediaMissing: ms.missing, mediaCount: m.media_count || 0, pinned: Boolean(pinned),
    ...(tag ? { tag } : {}) };
}

/**
 * Основание по машине (и сообщению, и документам). plate — госномер; msg — id сообщения группы
 * (или до трёх через запятую); tags — роли этих сообщений (rent — аренда-факт, book — бронь под вопросом);
 * docs — номера документов (договор, акт возврата); from — первый день календаря
 */
export async function evidenceOf({ plate = '', msg = '', tags = [], docs = [], from = '', acc = null, msgLimit = MSG_LIMIT } = {}, staff, now = Date.now()) {
  const out = { plate: plate || null, model: null, portal: null, ws: null, cal: null, messages: [], docs: [], acc: null };
  const key = plateKey(plate);
  const ids = String(msg || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 3);
  const tagOf = new Map(ids.map((id, i) => [id, ['rent', 'book'].includes(tags[i]) ? tags[i] : null]));
  let pin = ids[0] || null;
  if (key) {
    const snap = await getPortalSnapshot().catch(() => null);
    const car = (snap?.cars || []).find((c) => plateKey(c.plate) === key) || null;
    if (car) {
      out.plate = car.plate;
      out.model = car.model || null;
      const h = car.holder;
      const st = car.portalStatus || car.status || null;
      // Ремонт — его даты (с начала ремонта до «до»), а не даты ближайшей брони (у неё свой держатель)
      const svc = st === 'service' && car.repair;
      // Свободна сейчас — без дат и клиента: у свободной машины держатель — ближайшая бронь,
      // читалось бы «Свободно · 18.12 → 22.12». Брони видны в календаре ниже
      const free = st === 'free';
      out.portal = {
        status: st,
        from: free ? null : svc ? (car.repair.from ? dayOf(Date.parse(car.repair.from)) : null) : h?.from || null,
        to: free ? null : svc ? car.repair.until || null : h?.to || (car.repair?.until ?? null), client: svc || free ? null : clientName(h?.client),
        returnAt: car.returnAt || null, overdue: Boolean(car.overdue),
        source: car.source ? { kind: car.source.kind, by: car.source.by || null, at: car.source.at || null } : null
      };
      // На какое сообщение группы опирается портал
      if (!pin && car.last?.src === 'group' && car.last.ref) pin = String(car.last.ref);
    }
    // Автопрокат: что стоит сейчас и когда меняли
    const ws = getWsSnapshot();
    const wsCar = (ws?.cars || []).find((c) => plateKey(c.plate) === key) || null;
    if (!wsCompareOn()) out.ws = { off: true };
    else if (wsCar) {
      const nowSeg = (wsCar.segments || []).find((s) => Date.parse(s.from) <= now && now < Date.parse(s.to) && s.kind !== 'free');
      out.ws = { status: car?.wsStatus || wsCar.status || null, changedAt: wsChangedAt(plate),
        from: nowSeg ? dayOf(Date.parse(nowSeg.from)) : null, to: nowSeg ? dayOf(Date.parse(nowSeg.to) - 1) : null };
    } else out.ws = { missing: true };

    // Календарь: 4 недели, по умолчанию 2 назад и 2 вперёд от сегодня
    const first = isDay(from) ? from : dayOf(now - SPAN_DAYS * DAY_MS);
    const fromMs = dayStart(first);
    const toMs = fromMs + 2 * SPAN_DAYS * DAY_MS;
    const calSnap = await calendarSnapshot(fromMs, toMs).catch(() => null);
    const calCar = (calSnap?.cars || []).find((c) => plateKey(c.plate) === key) || null;
    const portalLane = (calCar?.segments || []).filter((s) => !s.ws && LANE_KINDS.has(s.kind))
      .map((s) => laneItem(s, fromMs, toMs)).filter(Boolean);
    let wsLane = null;
    let wsKnown = null;
    if (ws && wsCar) {
      wsLane = (wsCar.segments || []).filter((s) => LANE_KINDS.has(s.kind)).map((s) => laneItem(s, fromMs, toMs)).filter(Boolean);
      // Дни, за которые Автопрокат ничего не хранит (вне его окна) — серым
      const wf = ws.windowFrom ? Date.parse(ws.windowFrom) : null;
      const wt = ws.windowTo ? Date.parse(ws.windowTo) : null;
      wsKnown = { from: wf ? dayOf(Math.max(wf, fromMs)) : first, to: wt ? dayOf(Math.min(wt, toMs) - 1) : dayOf(toMs - 1) };
    }
    out.cal = { from: first, to: dayOf(toMs - 1), today: dayOf(now), days: 2 * SPAN_DAYS, portal: portalLane, ws: wsLane, wsKnown };

    // Сообщения группы по машине: последние и то, на которое опирается портал
    const rows = q.msgs.all(plate, key, msgLimit);
    const pins = new Set([pin, ...ids].filter(Boolean));
    for (const id of pins) {
      if (rows.some((m) => String(m.id) === id)) continue;
      const p = q.msg.get(id);
      if (p) rows.push(p);
    }
    out.messages = rows.sort((a, b) => b.ts.localeCompare(a.ts)).map((m) => messageView(m, staff, pins.has(String(m.id)), tagOf.get(String(m.id)) || null));
  } else if (ids.length) {
    out.messages = ids.map((id) => q.msg.get(id)).filter(Boolean).map((m) => messageView(m, staff, true, tagOf.get(String(m.id)) || null));
  }
  for (const id of docs.slice(0, 6)) {
    const d = q.doc.get(Number(id) || 0);
    if (d) out.docs.push({ id: d.id, kind: d.kind, number: d.number, at: d.created_at });
  }
  // Отчёт бухгалтера: не больше 40 дней (финансы видит владелец и админ — как эта вкладка)
  if (acc && isDay(acc.from) && isDay(acc.to) && acc.from <= acc.to && Date.parse(acc.to) - Date.parse(acc.from) <= 40 * DAY_MS) {
    out.acc = { kind: acc.kind, days: accountantEvidence(plate, acc.from, acc.to, acc.kind) };
  }
  return out;
}

/** GET /api/staff/analyst/evidence */
export async function analystEvidenceRoute(staff, req, res, url) {
  // Бухгалтер — тоже: она отвечает на денежные вопросы Аналитика (решение 14.12)
  if (!isOwnerOrAdmin(staff) && !isAccountant(staff)) throw new HttpError(403, 'owner_or_admin');
  const p = url.searchParams;
  const plate = String(p.get('plate') || '').trim().slice(0, 32);
  const msg = String(p.get('msg') || '').trim().slice(0, 200);
  const tags = String(p.get('tags') || '').split(',').slice(0, 3);
  const docs = String(p.get('docs') || '').split(',').map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0);
  const acc = isDay(p.get('accFrom')) && isDay(p.get('accTo'))
    ? { from: p.get('accFrom'), to: p.get('accTo'), kind: p.get('accKind') === 'expense' ? 'expense' : 'income' } : null;
  if (!plate && !msg && !docs.length && !acc) throw new HttpError(400, 'nothing');
  sendJson(res, 200, await evidenceOf({ plate, msg, tags, docs, from: p.get('from') || '', acc }, staff));
}
