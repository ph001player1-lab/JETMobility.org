/**
 * ============================================================================
 * «Booking cancelled» в рабочей группе → бронь снимается сама (решение владельца 27.12)
 * ============================================================================
 * 27.12 отчёт об отмене стал второй бронью, а настоящая осталась занимать машину. Правило в коде: отмена никогда не
 * создаёт бронь. Узнаёт её journal/cancelText.js (вид отчёта cancel или fields.cancel в другом отчёте), здесь — что делать:
 *  1. Найти бронь: на которую ответили → клиент (телефон, ник) → госномер → модель и даты. Примечание к другому отчёту
 *     («Note! Customer cancelled the booking for …») — брони того же клиента, кроме машины самого отчёта.
 *  2. Нашлась одна — снять: причина и предоплата по словам сообщения (cancelReasonOf), как «✖ Отменить бронь».
 *     Второй «Cancelled» в группу не пишем. Запись — в «Сделал сам» у Аналитика, с «↩ Отменить».
 *  3. Подходят несколько, клиент другой или «нужно отменить» — один короткий вопрос автору со списком.
 *  4. Бронь уже отменили в портале — ничего не делаем и не спрашиваем.
 *  5. Сообщение удалили или исправили на «не отмена» — бронь возвращается сама.
 * Что уже разобрали — таблица cancel_reports: после перезапуска ничего не теряется и не делается дважды.
 * ============================================================================
 */
import * as db from './db.js';
import { bookingCards, invalidateDeals } from './deals.js';
import { eventsOfOp, contactOf, sameModel, invalidateStatuses } from './vehicleStatus.js';
import { invalidateFleet } from './fleet.js';
import { listVehicles } from './fleetStore.js';
import { canonKey } from './plateAlias.js';
import { contactKeys, phoneKey } from './crm.js';
import { modelsNamed, fleetNames, vehicleModel, typoDistance } from './vehicleNames.js';
import { twinText } from './plateTwins.js';
import { cancelReasonOf, closeBooking, answerStaff } from './analystBookingAnswer.js';
import { textKey } from './journal/journal.js';
import { todayIso } from './dates.js';
import { noteEvent, dropEvent } from './newEvents.js';
import { quotedMessage } from './quotedReport.js';

/** Тишина после сообщения: отчёт шлют частями и сразу правят */
export const CANCEL_WAIT_MS = 15000;
/** Старые сообщения не трогаем: бронь за это время могли решить иначе */
const WINDOW_MS = 36 * 3600000;
const DAY_MS = 86400000;
const OPEN = ['planned', 'waiting', 'missed'];
const MAX_OPTIONS = 5;
const MAX_AGAIN = 2;
const ANALYST = 'ai:analyst';

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const iso = (ms) => new Date(ms).toISOString();
const dm = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '');
const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

let Q = null;
const q = () => Q || (Q = {
  fresh: db.raw.prepare(`SELECT m.* FROM wa_messages m WHERE m.source = 'live' AND m.ts >= ? AND m.repeat_of IS NULL AND m.status != 'ignored'
    AND instr(COALESCE(m.text, ''), '[portal ') = 0 AND (m.kind = 'cancel' OR json_extract(m.data, '$.fields.cancel') IS NOT NULL
      OR (m.quoted_id IS NOT NULL AND json_extract(m.data, '$.fields.prepayBack') IS NOT NULL))
    AND m.id NOT IN (SELECT message_id FROM cancel_reports) ORDER BY m.ts`),
  done: db.raw.prepare(`SELECT c.message_id, c.state AS c_state, c.sig, c.data AS c_data, m.* FROM cancel_reports c LEFT JOIN wa_messages m ON m.id = c.message_id
    WHERE c.at >= ? AND c.state != 'undone'`),
  get: db.raw.prepare('SELECT * FROM cancel_reports WHERE message_id = ?'),
  put: db.raw.prepare(`INSERT INTO cancel_reports (message_id, at, state, sig, data) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(message_id) DO UPDATE SET at = excluded.at, state = excluded.state, sig = excluded.sig, data = excluded.data`),
  drop: db.raw.prepare('DELETE FROM cancel_reports WHERE message_id = ?'),
  msg: db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?'),
  // Брони из отчётов группы, где машину ещё не назвали: карточки сделки у них нет
  loose: db.raw.prepare(`SELECT id, ts, text, status, data, author_name FROM wa_messages WHERE source = 'live' AND kind = 'booking' AND repeat_of IS NULL
    AND ts >= ? AND instr(COALESCE(text, ''), '[portal ') = 0 AND (status != 'ignored' OR json_extract(data, '$.cancelledBy') IS NOT NULL)`),
  looseOff: db.raw.prepare("UPDATE wa_messages SET status = 'ignored', data = json_set(COALESCE(data, '{}'), '$.cancelledBy', ?, '$.cancelledAt', ?, '$.cancelRefund', json(?)) WHERE id = ?"),
  // Наш вопрос, на который ответили: сам вопрос или напоминание о нём
  asked: db.raw.prepare("SELECT * FROM analyst_questions WHERE sent_id = ? OR (data LIKE '%' || ? || '%') ORDER BY id DESC LIMIT 1"),
  askedById: db.raw.prepare('SELECT * FROM analyst_questions WHERE id = ?'),
  askedOf: db.raw.prepare("SELECT * FROM analyst_questions WHERE msg_id = ? AND state IN ('queued', 'asked')"),
  gone: db.raw.prepare("UPDATE analyst_questions SET state = 'gone' WHERE id = ? AND state IN ('queued', 'asked')"),
  acts: db.raw.prepare("SELECT * FROM analyst_actions WHERE (key = ? OR key LIKE ? || ':%') ORDER BY id")
});

/** Отмена в этом сообщении: { sure, text } или null. Вид «отмена» выбрал человек в «Журнале» — верим ему */
export function cancelOf(row) {
  if (!row || !row.id || row.status === 'ignored') return null;
  const { cancel: c, prepayBack: back } = parse(row.data, {}).fields || {};
  if (c) return { sure: Boolean(c.sure), text: c.text || '', own: Boolean(c.own) };
  // Предоплату вернули ответом на саму бронь: «Return predeposit: 5.000 ₽» (решение владельца 02.01.2027)
  if (back && row.quoted_id) {
    const was = quotedMessage(row.quoted_id);
    if (was && (was.kind === 'booking' || (was.kind !== 'cancel' && /\[portal #/.test(String(was.text || ''))))) return { sure: true, text: back.text || '', back: true };
  }
  if (row.kind !== 'cancel') return null;
  return { sure: Boolean(row.edited_by && row.edited_by !== ANALYST), text: clip(row.text, 300) };
}

const sigOf = (row) => `${row.kind}|${row.status === 'ignored' ? 'off' : 'on'}|${textKey(row.text)}|${parse(row.data, {}).analystAdd || ''}`;

/* ------------------------------------------------------------ Брони */

const plateOf = (p) => canonKey(String(p || ''));

/** Все брони — открытые и снятые — одним видом: { cards, loose, refs, phones, nicks, names, plates, models, from, to, open, offAt } */
function bookingsNow(now) {
  const out = [];
  for (const c of bookingCards(now)) {
    if (!OPEN.includes(c.state) && c.state !== 'cancelled') continue;
    const last = c.parts[c.parts.length - 1];
    const refs = new Set();
    for (const p of c.parts) for (const x of [p, ...(p.dups || [])]) {
      refs.add(`${x.src}:${x.ref}`);
      if (x.opId) refs.add(`op:${x.opId}`);
    }
    out.push({ cards: [c], loose: null, refs, clients: [c.client, ...c.parts.map((p) => p.client)].filter(Boolean),
      plates: c.parts.filter((p) => !p.issued).map((p) => plateOf(p.v.plate)), models: [vehicleModel(last.v), `${last.v.brand || ''} ${last.v.model || ''}`.trim()],
      show: { plate: last.v.plate, model: vehicleModel(last.v) }, noDates: c.parts.some((p) => p.noDates),
      from: c.from, to: c.to, open: c.state !== 'cancelled', offAt: c.state === 'cancelled' ? c.end || 0 : null });
  }
  for (const row of q().loose.all(iso(now - 120 * DAY_MS))) {
    const d = parse(row.data, {});
    if ((d.plates || []).some((p) => p.role === 'main')) continue;
    const f = d.fields || {};
    out.push({ cards: [], loose: row, refs: new Set([`group:${row.id}`]), clients: [contactOf(f.contact)].filter(Boolean), plates: [],
      models: [f.model || clip(String(row.text || '').split('\n')[1], 40)].filter(Boolean), show: { plate: '', model: f.model || '' },
      from: f.from || null, to: f.to || null, open: row.status !== 'ignored', offAt: row.status === 'ignored' ? Date.parse(row.ts) : null });
  }
  for (const b of out) {
    b.phones = b.clients.flatMap((c) => [phoneKey(c.phone), ...contactKeys(c.name).phones.map(phoneKey)]).filter(Boolean);
    b.nicks = b.clients.map((c) => contactKeys(`${c.name} ${c.phone}`).telegram).filter(Boolean);
    b.names = b.clients.map((c) => norm(String(c.name || '').replace(/@\S+/g, ''))).filter((n) => n.length > 3);
  }
  // Одна бронь на нескольких машинах (один отчёт или одна операция) — это одна бронь
  const merged = [];
  for (const b of out) {
    const to = merged.find((m) => m.open === b.open && [...b.refs].some((r) => m.refs.has(r)));
    if (!to) { merged.push(b); continue; }
    for (const k of ['cards', 'clients', 'plates', 'models', 'phones', 'nicks', 'names']) to[k] = [...new Set([...to[k], ...b[k]])];
    b.refs.forEach((r) => to.refs.add(r));
    if (b.from && (!to.from || b.from < to.from)) to.from = b.from;
    if (b.to && (!to.to || b.to > to.to)) to.to = b.to;
  }
  return merged;
}

/** «#9546 H.D Sportster 1250 · 22.12–03.01 · …8807» — строка для вопроса в группе */
function labelOf(b) {
  const plates = [...new Set(b.cards.map((c) => c.parts[c.parts.length - 1].v.plate))].map((p) => `#${p}`).join(' + ');
  const c = b.clients[0];
  const tail = String(c?.phone || '').replace(/\D/g, '');
  const who = tail.length >= 8 ? `…${tail.slice(-4)}` : clip(c?.name, 24);
  const dates = b.noDates || !b.from ? 'no dates' : `${dm(b.from)}${b.to && b.to !== b.from ? `–${dm(b.to)}` : ''}`;
  return [`${plates} ${b.show.model}`.trim() || 'no plate', dates, who].filter(Boolean).join(' · ');
}

/* ------------------------------------------------------------ О какой брони речь */

/** Наш вопрос Аналитика, на который ответили этим сообщением, или null */
function questionOf(row, quoted) {
  if (!row.quoted_id) return null;
  const n = /\[portal #an(\d+)\]/.exec(String(quoted?.text || ''))?.[1];
  return (n ? q().askedById.get(Number(n)) : null) || q().asked.get(row.quoted_id, `"${row.quoted_id}"`) || null;
}

const phonesIn = (text) => contactKeys(String(text || '').replace(/@~?\d[\d\s]*/g, ' ')).phones.map(phoneKey).filter(Boolean);

/** Что сказано в сообщении о брони: { refs, phones, nick, name, plates, said, models, from, to, note, not } */
function factsOf(row, cancel) {
  const data = parse(row.data, {});
  const f = data.fields || {};
  const note = row.kind !== 'cancel' && !cancel.back;
  const text = [row.text, data.analystAdd].filter(Boolean).join('\n');
  const client = contactOf(f.contact);
  const plates = (data.plates || []).filter((p) => p.role !== 'mention');
  const named = note ? '' : f.model || plates.find((p) => p.model)?.model || '';
  const out = {
    refs: [], note, phones: [...new Set([...phonesIn(f.contact), ...(f.contact ? [] : phonesIn(text))])], nick: contactKeys(f.contact || text).telegram,
    name: norm(String(client?.name || '').replace(/@\S+/g, '')),
    plates: note ? [] : [...new Set(plates.map((p) => plateOf(p.plate)))],
    // Примечание к другому отчёту: отменили не его машину
    not: note ? new Set((data.plates || []).map((p) => plateOf(p.plate))) : null, self: `group:${row.id}`,
    said: named, models: namedModels(named) || namedModels(cancel.text) || [], from: note ? null : f.from || null, to: note ? null : f.to || null
  };
  // Ответ на альбом — это ответ на отчёт с его фото (quotedReport.js)
  const quoted = quotedMessage(row.quoted_id);
  const ask = questionOf(row, quoted);
  if (ask) {
    const d = parse(ask.data, {});
    out.ask = { id: ask.id, state: ask.state, kind: d.kind || (ask.fresh ? 'fresh' : ''), cancel: Boolean(d.cancel), fresh: Boolean(ask.fresh), by: ask.answer_msg_id };
    if (ask.msg_id) out.refs.push(`group:${ask.msg_id}`);
    if (!out.plates.length && d.plate) out.plates.push(plateOf(d.plate));
    if (!out.from && d.from) Object.assign(out, { from: d.from, to: d.to || null });
  } else if (quoted) {
    const m = /\[portal #(op)?(\d+)\b/.exec(String(quoted.text || ''));
    if (m) out.refs.push(m[1] ? `op:${m[2]}` : `portal:${m[2]}`, ...(m[1] ? eventsOfOp(Number(m[2])).map((e) => `portal:${e.id}`) : []));
    else {
      out.refs.push(`group:${quoted.id}`, ...(quoted.repeat_of ? [`group:${quoted.repeat_of}`] : []));
      // Ответ на отчёт: клиент и машина — оттуда, если в самом сообщении их нет
      const qd = parse(quoted.data, {});
      if (!out.phones.length) out.phones = phonesIn(qd.fields?.contact);
      if (!out.nick) out.nick = contactKeys(qd.fields?.contact).telegram;
      if (!note && !out.plates.length && !out.phones.length) out.plates = (qd.plates || []).filter((p) => p.role === 'main').map((p) => plateOf(p.plate));
    }
  }
  return out;
}

function namedModels(text) {
  if (!String(text || '').trim()) return null;
  const r = modelsNamed(text, fleetNames(listVehicles()));
  return r.models.length && r.number !== 'off' ? r.models : null;
}

const meet = (b, f) => !b.from || !f.from || (b.from <= (f.to || f.from) && (b.to || b.from) >= f.from);
const nearPlate = (a, b) => a.length === b.length && a.length >= 3 && typoDistance(a, b) === 1;
const isModel = (b, f) => (f.models.length ? b.models.some((m) => f.models.includes(m)) || b.models.some((m) => (namedModels(m) || []).some((x) => f.models.includes(x)))
  : Boolean(f.said) && sameModel(f.said, b.models));

/** Среди броней list — та, о которой говорит сообщение: { hit: [бронь] } · { ask: [варианты] } · {} — не нашли */
export function matchBooking(f, list) {
  const own = list.filter((b) => !b.refs.has(f.self));
  const phoneOk = (b) => !f.phones.length || !b.phones.length || b.phones.some((p) => f.phones.includes(p));
  // Сузить, пока подходит больше одной: дни начала, потом пересечение дней
  const byDates = (l) => {
    if (l.length < 2 || !f.from) return l;
    const same = l.filter((b) => b.from === f.from);
    if (same.length) return same;
    const near = l.filter((b) => meet(b, f));
    return near.length ? near : l;
  };
  // 1. Ответ на саму бронь
  const quoted = f.note ? [] : own.filter((b) => f.refs.some((r) => b.refs.has(r)));
  if (quoted.length === 1) return phoneOk(quoted[0]) ? { hit: quoted, how: 'quote' } : { ask: quoted };
  // 2. Клиент
  const mine = own.filter((b) => b.phones.some((p) => f.phones.includes(p)) || (f.nick && b.nicks.includes(f.nick))
    || (!f.phones.length && !f.nick && f.name.length > 3 && b.names.includes(f.name))).filter((b) => !f.not || !b.plates.length || !b.plates.every((p) => f.not.has(p)));
  if (mine.length) {
    let left = mine;
    if (f.plates.length) {
      const on = mine.filter((b) => b.plates.some((p) => f.plates.includes(p)));
      const near = on.length ? on : mine.filter((b) => !b.plates.length || b.plates.some((p) => f.plates.some((x) => nearPlate(p, x))));
      if (!near.length) return { ask: mine };           // клиент тот, а машина названа другая
      left = near;
    }
    if (f.models.length || f.said) {
      const m = left.filter((b) => isModel(b, f));
      if (m.length) left = m;
      else if (f.note) return {};                        // «отменил бронь на Meteor», а такой брони у клиента нет
    }
    left = byDates(left);
    const byName = !f.phones.length && !f.nick;
    const extra = f.plates.length || f.models.length || f.from;
    return left.length === 1 && (!byName || extra) ? { hit: left, how: 'client' } : { ask: left };
  }
  if (f.note) return {};
  // 3. Госномер
  const on = byDates(own.filter((b) => b.plates.some((p) => f.plates.includes(p))));
  if (on.length) {
    const ok = on.filter((b) => phoneOk(b) && meet(b, f));
    return ok.length === 1 ? { hit: ok, how: 'plate' } : { ask: on };
  }
  // 4. Модель и даты
  const like = f.models.length || f.said ? own.filter((b) => isModel(b, f)) : [];
  const day = f.from ? like.filter((b) => b.from === f.from && phoneOk(b)) : [];
  if (day.length === 1 && !f.phones.length) return { hit: day, how: 'dates' };
  if (day.length) return { ask: day };
  if (like.length) return { ask: byDates(like) };
  return {};
}

/** Среди недавно снятых: бронь уже отменили в портале или другим сообщением */
function alreadyOff(f, off, hit) {
  const r = matchBooking(f, off);
  const was = r.hit || [];
  if (!was.length) return false;
  if (!hit) return true;
  // Отменили одну из двух броней клиента и написали об этом: вторую не трогаем, если не сказано, что речь о ней
  const points = (b) => (f.plates.length && b.plates.some((p) => f.plates.includes(p))) || (f.from && b.from === f.from) || f.refs.some((x) => b.refs.has(x));
  return !points(hit) || points(was[0]);
}

/* ------------------------------------------------------------ Снять бронь */

const HEAD_ONLY = /^[^\p{L}]*(the\s+)?(client|customer|booking|reservation|бронь|брони|клиент)?\s*[\p{L}]+\s*[^\p{L}]*$/iu;
/** Слова о причине: без номера машины, контакта, дат и голого заголовка «Booking cancelled» */
function saidOf(text, cancelText) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean)
    .filter((l) => !/#\s?\d{2,5}\b/.test(l) || l.split(/\s+/).length > 6).filter((l) => !/^contact\b|^(from|to|rental start|rental ends?|date)\s*:/i.test(l))
    .filter((l) => l.replace(/[+\d\s()\-@.:/]/g, '').length > 3).filter((l, i) => !(i === 0 && HEAD_ONLY.test(l)));
  return clip(lines.join('. ').replace(/\.\s*\./g, '.'), 400) || clip(cancelText, 300);
}

/** Снять бронь (все её машины или только названные) от имени Аналитика. Возвращает, сколько снято */
async function closeOne(row, b, f, { answer, by, partial = true }, now) {
  const said = `${saidOf(row.text, cancelOf(row)?.text)}${answer ? `. ${answer}` : ''}`;
  const why = cancelReasonOf(said);
  // «Return predeposit» — предоплату вернули, даже если слово написано с ошибкой; сумма в батах — столько и вернули
  if (cancelOf(row)?.back) {
    if (why.refund.mode === 'kept') why.refund = { mode: 'returned' };
    if (why.code === 'other') why.comment = `предоплату вернули: «${clip(said, 160)}»`;
  }
  if (!partial && why.refund.mode === 'partial') why.refund = { mode: 'kept' };
  why.keptAt = row.ts; // отказ — день сообщения, даже если бронь закрываем позже, после ответа
  const staff = answerStaff(by, answer ? 'group' : 'message');
  const { recordBookingAnswer } = await import('./analyst.js');
  const key = `msg:${row.id}`;
  const save = (data) => {
    const n = q().acts.all(`bookans:${key}`, `bookans:${key}`).length;
    return recordBookingAnswer(n ? `${key}:${n + 1}` : key, { mode: 'cancel', from: b.from, to: b.to, by, where: 'message', msgId: row.id, answer: clip(said, 300),
      code: why.code, comment: why.comment, refund: why.refund.mode, ...data });
  };
  if (b.loose) {
    q().looseOff.run(row.id, row.ts, JSON.stringify(why.refund), b.loose.id);
    for (const x of q().askedOf.all(b.loose.id)) q().gone.run(x.id);
    save({ plate: null, what: b.show.model || 'бронь без номера машины', undo: { loose: [{ id: b.loose.id, status: b.loose.status }] } });
    invalidateStatuses();
    invalidateDeals();
    invalidateFleet();
    return 1;
  }
  // В брони несколько машин, а назвали одну — снимаем её; операция портала снимается целиком
  const named = f.plates.length && b.cards.length > 1 ? b.cards.filter((c) => f.plates.includes(plateOf(c.parts[c.parts.length - 1].v.plate))) : [];
  let n = 0;
  for (const old of named.length ? named : b.cards) {
    const c = bookingCards(now).find((x) => x.id === old.id);
    if (!c || !OPEN.includes(c.state)) { n += c?.state === 'cancelled' && n ? 1 : 0; continue; }
    const last = c.parts[c.parts.length - 1];
    const res = await closeBooking(c, why, { staff, quiet: true }, now);
    save({ plate: last.v.plate, vehicleId: last.v.id, from: c.from, to: c.to, undo: res.undo, no: res.no || null });
    console.log(`Analyst: booking #${last.v.plate} ${c.from} cancelled by the group message ${row.id} (${why.code})`);
    n += 1;
  }
  return n;
}

/* ------------------------------------------------------------ Вопрос автору */

const optionOf = (b) => ({ ref: [...b.refs][0], label: labelOf(b), plates: b.plates, phones: b.phones });
const HOW = "Please send the plate number or the client's phone.";
function questionText(options, again = false) {
  const head = again ? "Sorry, I didn't get it. " : '';
  if (!options.length) return `${head}Which booking is cancelled?\n${HOW}`;
  if (options.length === 1) return `${head}Is this booking cancelled?\n${options[0].label}\nReply «yes» or «no».`;
  return `${head}Which booking is cancelled?\n${options.map((o, i) => `${i + 1}. ${o.label}`).join('\n')}\nReply with the number (or «all»).`;
}

async function ask(row, list, now) {
  const options = (list.length > MAX_OPTIONS ? [] : list).map(optionOf);
  const { askAboutMessage } = await import('./analystQuestions.js');
  return askAboutMessage(row, questionText(options), now, { cancel: { options, again: 0 } });
}

const YES = /(^|[^\p{L}])(yes|yep|yeah|correct|right|cancel+ed|canceled|confirm(ed)?|ok|okay|да|верно|ага|отменил\p{L}*|отменен\p{L}*|отмена|ใช่|ยกเลิก)(?![\p{L}])|👍/iu;
const NO = /(^|[^\p{L}])(no|nope|not|none|neither|wrong|нет|не|ни\s+одн\p{L}*|неверно|ไม่)(?![\p{L}])/iu;
const ALL = /(^|[^\p{L}])(all|both|все|всё|обе|оба|ทั้งหมด)(?![\p{L}])/iu;

/** Ответ на «какая бронь отменена?»: { pick: [ref] } · { no: true } · {} — не поняли. Чистая функция */
export function readCancelAnswer(options, text) {
  const s = twinText(text).trim();
  const plates = [...s.matchAll(/#?\s?(\d{2,5})(?!\d)/g)].map((m) => plateOf(m[1]));
  const phones = phonesIn(s);
  const byWord = options.filter((o) => o.plates.some((p) => plates.includes(p)) || o.phones.some((p) => phones.includes(p)));
  const nums = /^[\s#]*\d(\s*(,|and|и|&|\+)\s*\d)*\s*([.)!]|$|\s+[\p{L}])/iu.test(s) ? [...s.matchAll(/(?<!\d)(\d)(?!\d)/g)].map((m) => Number(m[1])).filter((n) => n >= 1 && n <= options.length) : [];
  if (NO.test(s) && !byWord.length && !nums.length) return { no: true };
  if (options.length > 1 && ALL.test(s)) return { pick: options.map((o) => o.ref) };
  if (byWord.length) return { pick: byWord.map((o) => o.ref) };
  if (nums.length && (options.length > 1 || nums[0] === 1)) return { pick: [...new Set(nums)].map((n) => options[n - 1].ref) };
  if (options.length === 1 && YES.test(s)) return { pick: [options[0].ref] };
  return {};
}

/**
 * Автор ответил на наш вопрос об отмене (analystQuestions.js). { result } — готово; { again, cancel } — спросить ещё раз
 */
export async function answerCancel(msgId, cancel, text, by, now = Date.now()) {
  const row = q().msg.get(msgId);
  if (!row) return { result: 'gone' };
  const options = cancel.options || [];
  const said = readCancelAnswer(options, text);
  const save = (state) => q().put.run(row.id, iso(now), state, sigOf(row), JSON.stringify({ answer: clip(text, 200) }));
  if (said.no) { save('no'); return { result: 'kept' }; }
  const list = bookingsNow(now);
  const open = list.filter((b) => b.open);
  let picks = said.pick ? open.filter((b) => said.pick.some((r) => b.refs.has(r))) : [];
  let f = { ...factsOf(row, cancelOf(row) || { text: '' }), plates: [] };
  if (!said.pick) {
    // Назвали машину или телефон, которых нет среди вариантов
    const plates = [...twinText(text).matchAll(/#?\s?(\d{2,5})(?!\d)/g)].map((m) => plateOf(m[1]));
    const own = { ...f, note: false, not: null, refs: [], plates, phones: phonesIn(text), nick: contactKeys(text).telegram, name: '', models: namedModels(text) || [], said: '', from: null, to: null };
    const r = plates.length || own.phones.length || own.nick || own.models.length ? matchBooking(own, open) : {};
    if (r.hit) { picks = r.hit; f = own; }
    else if (r.ask?.length && r.ask.length <= MAX_OPTIONS && (cancel.again || 0) < MAX_AGAIN) {
      const next = r.ask.map(optionOf);
      return { again: questionText(next), cancel: { options: next, again: (cancel.again || 0) + 1 } };
    } else if (plates.length && alreadyOff(own, list.filter((b) => !b.open), null)) { save('already'); return { result: 'already' }; }
  }
  if (!picks.length) {
    // Пока ждали ответа, бронь отменили в портале — делать нечего
    if (said.pick) { save('already'); return { result: 'already' }; }
    if ((cancel.again || 0) < MAX_AGAIN) return { again: questionText(options, true), cancel: { options, again: (cancel.again || 0) + 1 } };
    save('lost');
    noteEvent(row, 'booking cancelled, but the booking was not found');
    return { result: 'unclear' };
  }
  let n = 0;
  for (const [i, b] of picks.entries()) n += await closeOne(row, b, f, { answer: /\p{L}{4}/u.test(text) ? clip(text, 200) : '', by, partial: i === 0 }, now);
  save(n ? 'done' : 'already');
  return { result: n ? 'cancelled' : 'already' };
}

/* ------------------------------------------------------------ Одно сообщение */

// Вопросы, на которые «отменили» — уже ответ: их разбирает analystQuestions.js
const answersIt = (ask, row) => ask && (ask.state === 'asked' || ask.by === row.id) && !(ask.fresh && ask.kind !== 'msg') && !(ask.kind === 'msg' && !ask.cancel);

/** Разобрать отмену в сообщении. Возвращает, что сделано: done | ask | already | answer | none | lost. quiet — никого не спрашивать */
async function applyOne(row, now, { quiet = false } = {}) {
  const cancel = cancelOf(row);
  if (!cancel) return null;
  const save = (state, extra = {}) => {
    q().put.run(row.id, iso(now), state, sigOf(row), JSON.stringify(extra));
    // Отмену прочли, а бронь снять не смогли — в список «Система этого ещё не умеет»
    if (state === 'lost' || state === 'failed') noteEvent(row, 'booking cancelled, but the booking was not found'); else dropEvent(row.id);
    return state;
  };
  const f = factsOf(row, cancel);
  if (answersIt(f.ask, row)) return save('answer', { q: f.ask.id });
  const by = row.author_name || (row.author ? `+${row.author}` : '');
  const list = bookingsNow(now);
  const open = list.filter((b) => b.open);
  const recent = list.filter((b) => !b.open && (b.offAt >= Date.parse(row.ts) - DAY_MS || (b.to || '') >= todayIso(new Date(now))));
  const r = matchBooking(f, open);
  // Возврат предоплаты — отмена, только если ответили на саму бронь и технику ещё не выдали
  if (cancel.back && !(r.hit && r.how === 'quote')) return save('none');
  if (alreadyOff(f, recent.filter((b) => !r.hit || b.offAt >= Date.parse(row.ts) - DAY_MS), r.hit?.[0] || null)) return save('already');
  if (r.hit && cancel.sure) {
    try {
      const n = await closeOne(row, r.hit[0], f, { by }, now);
      for (const x of q().askedOf.all(row.id)) if (parse(x.data, {}).cancel) q().gone.run(x.id);
      return save(n ? 'done' : 'already', { how: r.how });
    } catch (err) {
      console.error(`Cancel report ${row.id}: booking not cancelled:`, err.code || err.message);
      return save('failed', { error: clip(err.code || err.message, 80) });
    }
  }
  const options = r.hit || r.ask || [];
  // Исправили сам отчёт о брони — её больше нет
  if (!options.length && cancel.own) return save('already');
  // Примечание или слово в переписке, а подходящей брони нет — не спрашиваем
  if (quiet || (!options.length && (f.note || !cancel.sure || !headOf(row)))) return save('none');
  return save(await ask(row, options, now) ? 'ask' : 'lost', { n: options.length });
}

/** Об отмене — первая строка сообщения, а не слово в переписке */
const headOf = (row) => {
  const first = String(row.text || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  return first.length <= 60 && textKey(first).includes(textKey(cancelOf(row)?.text || '-').slice(0, 20));
};

/** Сообщение удалили или исправили — вернуть брони, снятые по нему. why — для журнала */
async function takeBack(id, why) {
  const { reopenStale } = await import('./analyst.js');
  let n = 0;
  for (const a of q().acts.all(`bookans:msg:${id}`, `bookans:msg:${id}`)) if (a.state === 'applied' && await reopenStale(a, parse(a.data, {}), why)) n += 1;
  for (const x of q().askedOf.all(id)) if (parse(x.data, {}).cancel) q().gone.run(x.id);
  return n;
}

/* ------------------------------------------------------------ Обход */

let running = null;
/** Разобрать все отмены за 36 часов, до которых ещё не дошли, и вернуть брони, если сообщение убрали или исправили */
export async function scanCancels(now = Date.now()) {
  if (running) await running.catch(() => {});
  running = (async () => {
    const out = {};
    const bump = (k) => { if (k) out[k] = (out[k] || 0) + 1; };
    for (const r of q().done.all(iso(now - WINDOW_MS))) {
      const row = r.id ? r : null;
      if (row && sigOf(row) === r.sig) continue;
      if (row && cancelOf(row)) {
        // Текст поправили: снятую бронь — вернуть и разобрать заново
        if (r.c_state === 'done') await takeBack(r.message_id, 'сообщение об отмене исправили');
        if (r.c_state !== 'ask' || !q().askedOf.all(r.message_id).length) q().drop.run(r.message_id);
        else bump(await applyOne(row, now));
        continue;
      }
      if (await takeBack(r.message_id, 'сообщение об отмене удалили или исправили')) bump('back');
      if (row) q().put.run(r.message_id, iso(now), 'undone', sigOf(row), '{}');
      else q().drop.run(r.message_id);
    }
    for (const row of q().fresh.all(iso(now - WINDOW_MS))) bump(await applyOne(row, now));
    if (Object.keys(out).length) console.log('Cancel reports:', JSON.stringify(out));
    return out;
  })();
  try { return await running; } finally { running = null; }
}

/** Разобрать одну отмену сейчас и молча: подходящей брони нет — ничего не спрашиваем (разовые исправления) */
export async function cancelNow(id, now = Date.now()) {
  if (running) await running.catch(() => {});
  const row = q().msg.get(id);
  return row && !q().get.get(id) ? applyOne(row, now, { quiet: true }) : null;
}

/** Пришло, исправлено или удалено сообщение группы: через 15 секунд тишины — разобрать отмены */
let timer = null;
export function cancelSoon(wait = CANCEL_WAIT_MS) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; scanCancels().catch((err) => console.error('Cancel reports failed:', err.message)); }, wait);
  timer.unref();
}

/** Это сообщение — отмена брони (ответом на вопрос «допишите номер, даты» пришло «Booking cancelled») */
export const isCancelMessage = (id) => Boolean(cancelOf(q().msg.get(id))?.sure);
