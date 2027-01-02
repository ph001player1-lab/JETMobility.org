/**
 * 🤝 Обещали — ответили? (решение владельца 01.01.2027, авиационная система)
 * Бот сказал клиенту «передаю менеджеру», а человек не ответил: для пульта это «клиент ждёт нас», даже если последнее
 * слово за ботом и у клиента уже есть бронь. Раньше пульт смотрел на последнее слово и на первую заявку чата, видел
 * старую аренду и писал «делать ничего не нужно», а срочный вопрос о замене никто не брал.
 *
 * Ответом считается то, что сделал человек: написал клиенту, взял заявку, отметил «говорю с личного номера» или
 * «Ответ не нужен». Ответ с рабочего телефона, который портал узнал из истории, — тоже (handReply.js). Только чтение: ничего не пишет и никому не отправляет.
 */
import * as db from './db.js';
import { chatForRequest } from './botChats.js';
import { untakenNew, clientsWaiting } from './leadRoute.js';
import { directOf } from './requestDirect.js';
import { handAt } from './handReply.js';
import { DAY_MS } from './util.js';

/** Старше недели — уже не «клиент ждёт ответа», а старая заявка (ею занимается «Движение») */
const FRESH_MS = 7 * DAY_MS;
/** Обычный вопрос становится красным через 15 минут, срочный — сразу */
export const RED_AFTER_MS = 15 * 60000;

let Q = null;
const q = () => Q || (Q = {
  human: db.raw.prepare("SELECT MAX(at) AS at FROM bot_messages WHERE chat_key = ? AND who = 'manager' AND deleted_at IS NULL"),
  quiet: db.raw.prepare('SELECT no_reply_at AS at FROM bot_chats WHERE chat_key = ?'),
  // «Ответ не нужен» на пульте: последнее слово могло быть за ботом, поэтому решение помнит само событие
  waved: db.raw.prepare("SELECT MAX(done_at) AS at FROM ap_events WHERE kind = 'promise' AND chat_key = ? AND done_by IS NOT NULL"),
  handed: db.raw.prepare("SELECT at FROM bot_handoffs WHERE chat_key = ? AND outcome IN ('now', 'accepted') AND at > ? ORDER BY at LIMIT 1"),
  // Автопилот: почему заявку не оформит бот (apDeal.js) и когда он сам взялся за ожидающую (apPickup.js)
  refused: db.raw.prepare("SELECT at, json_extract(data, '$.why') AS why FROM ap_events WHERE kind = 'manager' AND request_id = ? AND at >= ? AND json_extract(data, '$.why') NOT LIKE 'взял(а)%' ORDER BY id DESC LIMIT 1"),
  picked: db.raw.prepare("SELECT MAX(at) AS at FROM ap_events WHERE kind = 'picked' AND request_id = ?"),
  asked: db.raw.prepare("SELECT text FROM bot_messages WHERE chat_key = ? AND who = 'client' AND deleted_at IS NULL AND text IS NOT NULL AND text != '' ORDER BY id DESC LIMIT 1")
});

const HOLD_PICK_MS = 10 * 60000;
const later = (...list) => list.filter(Boolean).sort().pop() || '';

/**
 * Кому обещали и не ответили: Map чат → { since, urgent, requestId, kind, text }. kind: question — вопрос менеджеру никто не
 * взял, request — никто не взял заявку, а бот ещё и передал вопрос или не может её оформить (why), lead — разговор взяли, клиент
 * ждёт ведущего
 */
export function openPromises(now = Date.now(), { requests = null } = {}) {
  const from = new Date(now - FRESH_MS).toISOString();
  const out = new Map();
  const put = (key, x) => {
    const cur = out.get(key);
    if (!cur) return void out.set(key, x);
    // Несколько обещаний одному клиенту — одна строка: ждёт с первого, срочно, если срочно хоть одно
    out.set(key, { ...(x.since < cur.since ? x : cur), urgent: cur.urgent || x.urgent });
  };
  const answered = (key) => later(q().human.get(key)?.at, q().quiet.get(key)?.at, q().waved.get(key)?.at, handAt(key));
  for (const r of requests || db.listActiveRequests()) {
    if (!untakenNew(r) || directOf(r.id)) continue;
    const c = chatForRequest(r);
    if (!c) continue;
    const question = r.kind === 'question';
    const picked = q().picked.get(r.id)?.at || '';
    // Автопилот только что взялся за вопрос сам: ждём, чем кончится. Заявку он или оформляет, или объяснил, почему нет
    if (question && picked && now - Date.parse(picked) < HOLD_PICK_MS) continue;
    const done = later(answered(c.chat_key), question ? '' : picked);
    // Вопрос — сам по себе обещание; у заявки обещание — переданный в неё вопрос
    const no = question ? null : q().refused.get(r.id, later(r.created_at, done));
    const first = question && r.created_at > done ? r.created_at : q().handed.get(c.chat_key, later(r.created_at, done))?.at || no?.at;
    if (!first || first < from) continue;
    put(c.chat_key, { since: Date.parse(first), urgent: r.priority === 'urgent', requestId: r.id, kind: question ? 'question' : 'request', why: no?.why || '', text: q().asked.get(c.chat_key)?.text || '' });
  }
  for (const w of clientsWaiting(now)) {
    if (w.since < from) continue;
    put(w.chat_key, { since: Date.parse(w.since), urgent: false, requestId: w.leadRequestId || null, kind: 'lead', text: q().asked.get(w.chat_key)?.text || '' });
  }
  return out;
}
