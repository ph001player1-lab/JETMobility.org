/**
 * Сделки автопилота (таблица ap_deals): один шаг на заявку.
 *   approve — ждём кнопку диспетчера; way — клиент выбирает способ оплаты; details — реквизиты у клиента, ждём чек;
 *   receipt — чек пришёл, решает человек; booked — бронь стоит; queue — последнюю машину сейчас оплачивает другой;
 *   again — машина освободилась, спросили «оформляем?»; off — закончили без брони.
 *   money: none | wait (чек есть, деньги не подтвердили) | ok | missing (не дошли).
 * Только база и ничего больше: этот файл берут и те, кто об автопилоте не знает (requestMerge, wabot, напоминания).
 */
import * as db from './db.js';
import { nowIso } from './util.js';

export const AUTO_ID = 'autopilot';
export const AUTO_NAME = 'Автопилот';
/** Столько первых оплат — только через кнопку диспетчера, и о каждом чеке он узнаёт в Telegram */
export const FIRST_BY_HAND = 20;
/** Шаги, на которых клиента ведёт бот, — и на которых за сделкой держится машина */
export const LEADS = ['approve', 'way', 'details', 'receipt', 'queue', 'again'];
export const HOLDS = ['approve', 'way', 'details', 'receipt'];
const list = (a) => a.map((x) => `'${x}'`).join(', ');
const RECEIPT_MS = 3 * 86400000;

let Q = null;
const q = () => Q || (Q = {
  one: db.raw.prepare('SELECT * FROM ap_deals WHERE id = ?'),
  byRequest: db.raw.prepare('SELECT * FROM ap_deals WHERE request_id = ?'),
  live: db.raw.prepare(`SELECT * FROM ap_deals WHERE chat_key = ? AND state IN (${list(LEADS)}) ORDER BY id DESC LIMIT 1`),
  last: db.raw.prepare('SELECT * FROM ap_deals WHERE chat_key = ? AND updated_at >= ? ORDER BY updated_at DESC, id DESC LIMIT 1'),
  leads: db.raw.prepare(`SELECT 1 FROM ap_deals WHERE request_id = ? AND state IN (${list(LEADS)})`),
  // Чек клиента: на реквизиты сейчас, вдогонку после срока или второй раз, если деньги не дошли
  forReceipt: db.raw.prepare(`SELECT * FROM ap_deals WHERE chat_key = ? AND (state IN ('details', 'receipt') OR (state = 'off' AND pay_amount IS NOT NULL AND updated_at >= ?) OR (state = 'booked' AND money = 'missing'))
    ORDER BY CASE state WHEN 'details' THEN 0 WHEN 'receipt' THEN 1 WHEN 'booked' THEN 2 ELSE 3 END, id DESC LIMIT 1`),
  // Документы клиента: по брони, по которой ещё не выдали, а ещё до неё — пока оформляет бот
  papers: db.raw.prepare(`SELECT * FROM ap_deals WHERE chat_key = ? AND ((state = 'booked' AND date_from >= ?) OR state IN (${list(LEADS)})) ORDER BY CASE state WHEN 'booked' THEN 0 ELSE 1 END, date_from, id DESC`),
  booked: db.raw.prepare("SELECT * FROM ap_deals WHERE state = 'booked' AND date_from >= ? ORDER BY date_from, id"),
  allLive: db.raw.prepare(`SELECT * FROM ap_deals WHERE state IN (${list(LEADS)}) ORDER BY id`),
  money: db.raw.prepare("SELECT * FROM ap_deals WHERE money IN ('wait', 'missing') ORDER BY id"),
  paid: db.raw.prepare("SELECT COUNT(*) n FROM ap_deals WHERE state = 'booked' AND receipt_at IS NOT NULL AND COALESCE(json_extract(data, '$.test'), 0) = 0"),
  ref: db.raw.prepare('SELECT id FROM ap_deals WHERE receipt_ref = ? AND id != ?'),
  add: db.raw.prepare(`INSERT INTO ap_deals (request_id, chat_key, state, date_from, date_to, rent_thb, prepay_thb, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(request_id) DO UPDATE SET chat_key = excluded.chat_key, state = excluded.state, date_from = excluded.date_from, date_to = excluded.date_to, rent_thb = excluded.rent_thb, prepay_thb = excluded.prepay_thb,
      way = NULL, pay_amount = NULL, pay_cur = NULL, receipt = NULL, receipt_ref = NULL, receipt_at = NULL, updated_at = excluded.updated_at`)
});

const parse = (v) => { try { return JSON.parse(v || 'null') || {}; } catch { return {}; } };
const view = (r) => (r ? { ...r, data: parse(r.data), receipt: r.receipt ? parse(r.receipt) : null } : null);
const COLS = new Set(['state', 'vehicle_id', 'plate', 'model', 'rent_thb', 'extras_thb', 'prepay_thb', 'way', 'pay_amount', 'pay_cur', 'hold_until', 'approved_at', 'approved_by', 'receipt', 'receipt_ref', 'receipt_at', 'op_id', 'money', 'money_at', 'money_by']);

export const dealById = (id) => view(q().one.get(Number(id) || 0));
export const dealOfRequest = (id) => view(q().byRequest.get(Number(id) || 0));
/** Сделка, которую бот ведёт с этим клиентом сейчас; null — такой нет */
export const activeDeal = (chatKey) => view(q().live.get(String(chatKey)));
export const lastDeal = (chatKey, sinceMs) => view(q().last.get(String(chatKey), new Date(sinceMs).toISOString()));
export const dealForReceipt = (chatKey, now = Date.now()) => view(q().forReceipt.get(String(chatKey), new Date(now - RECEIPT_MS).toISOString()));
export const dealsForPapers = (chatKey, day) => q().papers.all(String(chatKey), day).map(view);
/** Брони автопилота с выдачей с этого дня */
export const bookedFrom = (day) => q().booked.all(day).map(view);
export const liveDeals = () => q().allLive.all().map(view);
export const moneyDeals = () => q().money.all().map(view).filter((d) => !d.data.test);
/** Сколько броней уже оплачено через бота: первые идут через кнопку диспетчера */
export const paidCount = () => q().paid.get().n;
export const refUsed = (ref, id) => Boolean(q().ref.get(String(ref), Number(id)));
/** Заявку сейчас ведёт бот: в группу о ней не пишем, напоминаний «ещё актуально?» не шлём */
export const autopilotLeads = (requestId) => Boolean(q().leads.get(Number(requestId) || 0));

/** Какие машины и на какие дни держит сделка: у комбо их несколько */
export const holdsOf = (d) => (d.data.combo?.length ? d.data.combo : [{ plate: d.plate, from: d.date_from, to: d.date_to }]).filter((h) => h.plate);

/** Записать шаг: patch — столбцы, more — добавить в data (undefined — убрать) */
export function put(d, patch = {}, more = null) {
  const cur = q().one.get(d.id);
  const row = { id: d.id, updated_at: nowIso() };
  for (const [k, v] of Object.entries(patch)) {
    if (!COLS.has(k)) throw new Error(`Unknown deal field: ${k}`);
    row[k] = v !== null && typeof v === 'object' ? JSON.stringify(v) : v ?? null;
  }
  if (more) row.data = JSON.stringify({ ...parse(cur.data), ...more });
  const keys = Object.keys(row).filter((k) => k !== 'id');
  db.raw.prepare(`UPDATE ap_deals SET ${keys.map((k) => `${k} = :${k}`).join(', ')} WHERE id = :id`).run(row);
  return dealById(d.id);
}

/** Начать (или начать заново) сделку по заявке: прежний способ оплаты и чек забываем */
export function openDeal({ requestId, chatKey, state, from, to, rent, prepay }, patch, data) {
  const now = nowIso();
  q().add.run(requestId, chatKey, state, from, to, rent, prepay, now, now);
  return put(dealOfRequest(requestId), patch, data);
}
