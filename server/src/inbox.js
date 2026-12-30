/**
 * ============================================================================
 * 📥 Необработанные входящие (решение владельца 26.12: выкаток много, диалоги теряться не должны)
 * ============================================================================
 * Сервер подтверждает приём сообщения сразу, а отвечает позже: ждёт, пока клиент допишет, думает ИИ. Раньше всё это
 * время сообщение жило только в памяти, и перезапуск его стирал: 22.12 новый клиент написал за минуту до выкатки и
 * остался без ответа. Теперь:
 *  - пришло — строка в таблице inbox; ответили — строки нет;
 *  - сервер запустился — всё, что осталось, обрабатывается тем же путём, что и новое сообщение, по порядку;
 *  - ответ клиенту не ушёл из-за сбоя — ещё одна попытка через минуту;
 *  - на сообщение уже ответили (бот успел или написал менеджер) — второй раз не отвечаем;
 *  - старше 3 часов или не вышло дважды — бот молчит, а разговор попадает к людям: «клиент ждёт ответа».
 *    Так же с сообщением, которое пролежало в очереди WhatsApp-бота, пока сервер не работал (spool.js): возраст
 *    считаем от того, когда клиент написал. Минуту ждём — вдруг менеджер уже ответил с телефона.
 * Бот отвечает только тем, кто написал сам: первым отсюда никому ничего не уходит.
 *
 * kind: wa — клиент в WhatsApp, wa_group — ответ в рабочей или финансовой группе WhatsApp, tg — Telegram.
 * ============================================================================
 */
import * as db from './db.js';
import { nowIso } from './util.js';

const MAX_AGE_MS = 3 * 3600000;
const MAX_TRIES = 2;
let RETRY_MS = 60 * 1000;
/** Когда человек написал: сообщение могло ждать сервер в очереди WhatsApp-бота */
const saidAt = (row, body) => Math.min(Date.parse(row.at), Date.parse(body?.ts || '') || Infinity);
/** Написано так давно, что ответ бота уже ни к чему */
export const tooLate = (ts, now = Date.now()) => now - (Date.parse(ts || '') || now) > MAX_AGE_MS;
/** Для проверок: другая пауза перед повтором */
export function _inboxTiming(retry) { RETRY_MS = retry; }

let Q = null;
const q = () => Q || (Q = {
  add: db.raw.prepare('INSERT OR IGNORE INTO inbox (kind, ref, chat_key, at, body) VALUES (?, ?, ?, ?, ?)'),
  begin: db.raw.prepare('UPDATE inbox SET started_at = ? WHERE id = ?'),
  again: db.raw.prepare('UPDATE inbox SET tries = tries + 1, started_at = NULL WHERE id = ?'),
  end: db.raw.prepare('DELETE FROM inbox WHERE id = ?'),
  one: db.raw.prepare('SELECT * FROM inbox WHERE id = ?'),
  all: db.raw.prepare('SELECT * FROM inbox ORDER BY id'),
  // Ответ после сообщения: бота — только если за это сообщение уже брались (иначе он отвечал на предыдущее)
  reply: db.raw.prepare(`SELECT 1 FROM bot_messages WHERE chat_key = ? AND ((who = 'manager' AND at > ?) OR (who = 'bot' AND auto IS NULL AND at > ?)) LIMIT 1`)
});
const quiet = (what, fn) => { try { return fn(); } catch (err) { console.error(`Inbox (${what}) failed:`, err.message); return null; } };

// Кто обрабатывает: { wa, wa_group, tg } — (body, id) → обработка; people(row, body) — разговор людям
let handlers = {};
let people = () => {};
// Над чем работаем сейчас (остановка сервера ждёт их) и что отложено до ответа на пачку
const busy = new Set();
const postponed = new Set();

/**
 * Сообщение пришло → номер строки; 0 — это же сообщение уже в работе (доставили повторно);
 * null — не записалось: обрабатываем как раньше, без страховки
 */
export function keepIncoming(kind, ref, chatKey, body) {
  return quiet('keep', () => {
    const r = q().add.run(kind, String(ref), chatKey || null, nowIso(), JSON.stringify(body));
    return r.changes ? Number(r.lastInsertRowid) : 0;
  });
}

/** Взялись отвечать (ещё раз — отсчёт заново: всё, что бот написал раньше, ответом не считается) */
export function beginIncoming(id) {
  if (!id) return;
  busy.add(id);
  postponed.delete(id);
  quiet('begin', () => q().begin.run(nowIso(), id));
}
/** Готово: ответили или отвечать не нужно */
export function doneIncoming(id) {
  if (!id) return;
  busy.delete(id);
  postponed.delete(id);
  quiet('done', () => q().end.run(id));
}
/** Ответ будет позже, вместе с пачкой (burst.js): строка остаётся, пока на пачку не ответят */
export function postponeIncoming(id) {
  if (!id) return;
  busy.delete(id);
  postponed.add(id);
  quiet('postpone', () => q().begin.run(null, id));
}

function failed(id, err) {
  busy.delete(id);
  const row = quiet('read', () => q().one.get(id));
  // Группа — без повтора (ответ мог уже уйти); клиент заблокировал бота — писать ему нельзя
  if (!row?.chat_key || err?.blocked) return doneIncoming(id);
  setTimeout(() => { quiet('retry', () => { const again = q().one.get(id); if (again) step(again, Date.now())?.(); }); }, RETRY_MS).unref?.();
  return undefined;
}

/** Опоздавшее сообщение: бот не отвечает; через минуту — людям, если за это время никто не ответил */
export function lateIncoming(id) {
  setTimeout(() => { quiet('late', () => { const row = q().one.get(id); if (row) step(row, Date.now())?.(); }); }, RETRY_MS).unref?.();
}

/**
 * Ответить на сообщения ids: fn выполнена — строк больше нет; не вышло — повтор через минуту. fn получает more(ids):
 * по ходу дела бот забрал ещё сообщения (клиент дописал, пока ИИ думал) — их судьба та же
 */
export async function workOn(ids, fn) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
  list.forEach(beginIncoming);
  const more = (extra) => (extra || []).filter(Boolean).forEach((id) => { if (!list.includes(id)) list.push(id); beginIncoming(id); });
  try {
    const r = await fn(more);
    list.forEach((id) => { if (!postponed.has(id)) doneIncoming(id); });
    return r;
  } catch (err) {
    list.forEach((id) => failed(id, err));
    throw err;
  }
}

/** Сколько сообщений обрабатываем прямо сейчас */
export const inboxBusy = () => busy.size;

/** Уже ответили — повторять не надо */
const answered = (row) => Boolean(row.chat_key && q().reply.get(row.chat_key, row.at, row.started_at || '9999'));

/** Что делать со строкой: закрыть, отдать людям или обработать ещё раз (тогда — функция запуска) */
function step(row, now, out = {}) {
  let body = null;
  try { body = JSON.parse(row.body); } catch { /* битая строка */ }
  if (!body || !handlers[row.kind]) { doneIncoming(row.id); return null; }
  if (answered(row)) {
    doneIncoming(row.id);
    out.answered = (out.answered || 0) + 1;
    return null;
  }
  if (now - saidAt(row, body) > MAX_AGE_MS || row.tries >= MAX_TRIES) {
    doneIncoming(row.id);
    if (row.chat_key) Promise.resolve().then(() => people(row, body)).catch((err) => console.error('Inbox (people) failed:', err.message));
    out.people = (out.people || 0) + 1;
    return null;
  }
  return () => {
    q().again.run(row.id);
    out.again = (out.again || 0) + 1;
    quiet(row.kind, () => handlers[row.kind](body, row.id));
  };
}

/** Запуск сервера: разобрать всё, что не успели до остановки */
export function startInbox(how, toPeople, now = Date.now()) {
  handlers = how;
  people = toPeople;
  const out = { again: 0, answered: 0, people: 0 };
  // Сначала решаем по всем строкам, потом запускаем: первый же ответ бота не должен закрыть остальные
  const go = (quiet('read', () => q().all.all()) || []).map((row) => step(row, now, out)).filter(Boolean);
  for (const run of go) quiet('again', run);
  // Сколько спасли за всё время — видно в «🧠 Обучении»
  if (out.again || out.people) quiet('saved', () => {
    const s = JSON.parse(db.getSetting('inbox.saved') || '{}');
    db.setSetting('inbox.saved', JSON.stringify({ again: (s.again || 0) + out.again, people: (s.people || 0) + out.people }));
  });
  if (out.again || out.answered || out.people) console.log(`Inbox after a restart: ${out.again} handled again, ${out.answered} already answered, ${out.people} left to people`);
  return out;
}
