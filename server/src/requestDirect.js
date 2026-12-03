/**
 * ============================================================================
 * Заявка: менеджер ведёт клиента со своего номера (личный WhatsApp, Telegram, звонки)
 * ============================================================================
 * Обычно менеджер отвечает клиенту из портала — пишет бот от имени компании.
 * Если разговор идёт с личного номера, менеджер отмечает это кнопкой
 * «📱 Веду с личного номера» в карточке заявки:
 *   — в карточке и на доске видно, кто и откуда ведёт клиента;
 *   — в истории заявки — запись (и когда вернули переписку в бот);
 *   — клиент, который замолчал в чате бота, не попадает в «Ждут ответа человека»:
 *     ему отвечают в другом месте.
 * Только отметка: бот клиенту ничего не пишет и сам ничего не меняет.
 * ============================================================================
 */

import * as db from './db.js';

db.raw.exec(`
  CREATE TABLE IF NOT EXISTS request_direct (
    request_id INTEGER PRIMARY KEY,
    channel    TEXT NOT NULL,
    contact    TEXT,
    by_email   TEXT,
    by_name    TEXT,
    at         TEXT NOT NULL
  );
`);

const q = {
  get: db.raw.prepare('SELECT * FROM request_direct WHERE request_id = ?'),
  all: db.raw.prepare('SELECT * FROM request_direct'),
  set: db.raw.prepare(`INSERT INTO request_direct (request_id, channel, contact, by_email, by_name, at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(request_id) DO UPDATE SET channel = excluded.channel, contact = excluded.contact, by_email = excluded.by_email, by_name = excluded.by_name, at = excluded.at`),
  off: db.raw.prepare('DELETE FROM request_direct WHERE request_id = ?')
};

/** Откуда менеджер ведёт клиента */
export const DIRECT_CHANNELS = ['whatsapp', 'telegram', 'phone'];

const view = (r) => (r ? { channel: r.channel, contact: r.contact || '', by: r.by_name || r.by_email || '', byEmail: r.by_email || '', at: r.at } : null);

export const directOf = (requestId) => view(q.get.get(Number(requestId)));
/** Все отметки сразу: Map(id заявки → отметка) — для списков */
export const directAll = () => new Map(q.all.all().map((r) => [r.request_id, view(r)]));

export function setDirect(requestId, { channel, contact }, staff) {
  q.set.run(Number(requestId), channel, contact || null, staff.email || null, String(staff.name || staff.email || '').slice(0, 80), new Date().toISOString());
  return directOf(requestId);
}
export const clearDirect = (requestId) => q.off.run(Number(requestId)).changes > 0;
