/**
 * «Система этого ещё не умеет» (решение владельца 27.12): в рабочей группе написали о том, для чего у портала нет вида
 * отчёта. Раньше такое сообщение подгоняли под ближайший вид — «Booking cancelled» стал бронью. Теперь ИИ говорит
 * «другое событие», портал ничего не выдумывает, а случай попадает в этот список. По нему в код добавляют новые правила.
 * Список — во вкладке «Настройки» → «🧠 Обучение».
 */
import * as db from './db.js';

const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
let Q = null;
const q = () => Q || (Q = {
  put: db.raw.prepare('INSERT INTO new_events (message_id, at, kind, event) VALUES (?, ?, ?, ?) ON CONFLICT(message_id) DO UPDATE SET kind = excluded.kind, event = excluded.event'),
  drop: db.raw.prepare('DELETE FROM new_events WHERE message_id = ?'),
  list: db.raw.prepare(`SELECT e.*, m.ts, m.text, m.status AS m_status FROM new_events e JOIN wa_messages m ON m.id = e.message_id
    WHERE m.status != 'ignored' ORDER BY m.ts DESC LIMIT ?`)
});

/** Записать случай: event — что произошло, несколькими словами; kind — чем портал посчитал сообщение */
export function noteEvent(row, event, kind = null) {
  if (!row?.id || !clip(event, 160)) return false;
  q().put.run(row.id, new Date().toISOString(), kind || row.kind || null, clip(event, 160));
  return true;
}
/** Сообщение исправили или прочли иначе — случая больше нет */
export const dropEvent = (id) => q().drop.run(id).changes > 0;

/** Для «Обучения»: последние случаи, сначала новые */
export const newEvents = (n = 40) => q().list.all(n).map((e) => ({ messageId: e.message_id, ts: e.ts, kind: e.kind, event: e.event, text: clip(e.text, 600) }));
