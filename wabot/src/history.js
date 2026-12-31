/**
 * 🕘 Прошлые переписки рабочего телефона. WhatsApp отдаёт их один раз — сразу после привязки, частями и вперемешку.
 * Серверу нужен конец каждого разговора: по нему бот понимает, кто пишет, и продолжает с последнего сообщения.
 * Без сети и библиотеки WhatsApp: проверяет server/test/workPhone.test.js.
 */

const DAY_MS = 86400000;
export const LIMITS = { days: 60, perChat: 40, chars: 500, batch: 100 };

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
export function packHistory(rows, now = Date.now(), { days, perChat, batch } = LIMITS) {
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
  for (let i = 0; i < out.length; i += batch) packs.push(out.slice(i, i + batch));
  return packs;
}
