/**
 * Очередь отчётов портала в группы WhatsApp (решение владельца 14.12.2026).
 *
 * Бот WhatsApp не на связи — отчёт (выдача, возврат, деньги) не теряется: ждёт здесь и уходит,
 * когда бот снова подключится, последней строкой «⏱ Sent late … event at 11:45». Правила:
 *  - только наши группы (postToGroup в wabot.js): клиентам из очереди ничего не уходит;
 *  - не старше 12 часов: более старое уже никому не нужно и только запутает;
 *  - по одному сообщению раз в 10 секунд, чтобы WhatsApp не принял это за рассылку;
 *  - фото в очередь не кладём: они уже в портале — в отчёте строка, сколько их.
 * Очередь — в настройке wabot_outbox (JSON), до 200 отчётов.
 */

import crypto from 'node:crypto';
import * as db from './db.js';

const KEY = 'wabot_outbox';
export const OUTBOX_MAX_AGE_MS = 12 * 3600000;
export const OUTBOX_GAP_MS = 10000;
const LIMIT = 200;

/** Ошибки, после которых отчёт ждёт бота: не на связи, не отвечает, оборвалось при отправке */
const WAIT_CODES = new Set(['not_connected', 'wabot_unreachable', 'internal_error']);
export const waitsForBot = (code) => WAIT_CODES.has(String(code || ''));

function read() {
  try {
    const items = JSON.parse(db.getSetting(KEY) || '[]');
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}
const write = (items) => db.setSetting(KEY, JSON.stringify(items));

/** Сколько отчётов ждёт бота */
export const outboxSize = () => read().length;

/** Положить отчёт в очередь: группа, текст, сколько было фото */
export function enqueueReport(group, text, photos = 0, now = Date.now()) {
  const items = read();
  items.push({ id: crypto.randomUUID(), group: String(group), text: String(text), photos: Number(photos) || 0, at: new Date(now).toISOString() });
  write(items.slice(-LIMIT));
}

/** Последние строки отчёта, ушедшего с опозданием: время события по Пхукету и фото */
export function lateLines(item) {
  const t = new Date(Date.parse(item.at) + 7 * 3600000).toISOString();
  const lines = [];
  if (item.photos) lines.push(`📷 ${item.photos} photo${item.photos === 1 ? '' : 's'} — in the portal`);
  lines.push(`⏱ Sent late: the WhatsApp bot was offline · event at ${t.slice(11, 16)} ${t.slice(8, 10)}.${t.slice(5, 7)}`);
  return lines;
}

let draining = false;

/**
 * Отправить всё, что ждёт (бот снова на связи). send(group, text) — отправка через бота.
 * Не ушло — останавливаемся, остальное ждёт следующего подключения. → { sent, dropped }
 */
export async function drainOutbox({ send, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), gapMs = OUTBOX_GAP_MS } = {}) {
  if (draining) return { sent: 0, dropped: 0, busy: true };
  draining = true;
  let sent = 0;
  let dropped = 0;
  try {
    for (;;) {
      const items = read();
      if (!items.length) break;
      const item = items[0];
      if (!(now() - Date.parse(item.at) <= OUTBOX_MAX_AGE_MS)) {
        write(items.filter((x) => x.id !== item.id));
        dropped++;
        continue;
      }
      if (sent) await sleep(gapMs);
      try {
        await send(item.group, [item.text, ...lateLines(item)].join('\n'));
      } catch (err) {
        console.error('Late report to a WhatsApp group failed, keeping the queue:', err.code || err.message);
        break;
      }
      // Пока отправляли, очередь могла пополниться — убираем только этот отчёт
      write(read().filter((x) => x.id !== item.id));
      sent++;
    }
  } finally {
    draining = false;
  }
  if (sent || dropped) console.log(`WhatsApp outbox: ${sent} late report(s) sent${dropped ? `, ${dropped} older than 12 h dropped` : ''}`);
  return { sent, dropped };
}
