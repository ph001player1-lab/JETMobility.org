/**
 * Доставлено клиенту: из обновлений WhatsApp («две галочки») — id наших сообщений в личных чатах.
 * Статусы WhatsApp: 2 — принял сервер (одна галочка), 3 — доставлено, 4 — прочитано, 5 — прослушано.
 * Одна галочка больше суток — телефон выключен или клиент заблокировал номер (server/src/autoSend.js).
 */
const DELIVERED = 3;
const isPersonal = (jid) => /@(s\.whatsapp\.net|lid)$/.test(String(jid || ''));

export const deliveredIds = (updates) => (updates || [])
  .filter((u) => u?.key?.fromMe && u.key.id && isPersonal(u.key.remoteJid) && Number(u.update?.status) >= DELIVERED)
  .map((u) => u.key.id);
