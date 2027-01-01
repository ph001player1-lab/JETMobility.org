/**
 * 🕘 Прошлые переписки рабочего телефона. WhatsApp отдаёт их один раз — сразу после привязки, частями и вперемешку.
 * По ней бот понимает, кто пишет, и продолжает с последнего сообщения, а мы видим, как работали с клиентами и курьерами.
 * Без сети и библиотеки WhatsApp: проверяет server/test/workPhone.test.js.
 */

const DAY_MS = 86400000;
/** Второй раз WhatsApp историю не отдаст, поэтому берём всё, что прислал (решение владельца 01.01.2027): bytes — потолок одной пачки */
export const LIMITS = { days: 400, perChat: 5000, chars: 2000, batch: 200, bytes: 180 * 1024 };

/** Сообщение истории → строка для сервера; null — не нужно (служебное, пустое, без адреса) */
export function historyRow(msg, { text = '', media = null, ts = 0 } = {}) {
  const jid = msg?.key?.remoteJid || '';
  if (!msg?.key?.id || !jid || !ts || (!String(text).trim() && !media)) return null;
  const group = jid.endsWith('@g.us');
  return {
    id: msg.key.id, ts: new Date(ts).toISOString(), own: Boolean(msg.key.fromMe), text: String(text || '').slice(0, LIMITS.chars), media: media || null,
    ...(group ? { groupId: jid, author: msg.key.participant || msg.participant || null } : { jid, alt: msg.key.remoteJidAlt || null }), name: msg.key.fromMe ? null : msg.pushName || null
  };
}

/** Последние сообщения каждого чата, старые первыми, пачками: [[…], […]] */
export function packHistory(rows, now = Date.now(), { days, perChat, batch, bytes = LIMITS.bytes } = LIMITS) {
  const since = now - days * DAY_MS;
  const chats = new Map();
  const seen = new Set();
  for (const r of rows) {
    if (!r || seen.has(r.id) || Date.parse(r.ts) < since) continue;
    seen.add(r.id);
    const chat = r.groupId || r.jid;
    if (!chats.has(chat)) chats.set(chat, []);
    chats.get(chat).push(r);
  }
  const out = [...chats.values()].flatMap((list) => list.sort((a, b) => a.ts.localeCompare(b.ts)).slice(-perChat));
  const packs = [];
  let pack = [], size = 0;
  for (const r of out) {
    const n = Buffer.byteLength(JSON.stringify(r)) + 1;
    if (pack.length && (pack.length >= batch || size + n > bytes)) { packs.push(pack); pack = []; size = 0; }
    pack.push(r);
    size += n;
  }
  if (pack.length) packs.push(pack);
  return packs;
}
