/**
 * Почему WhatsApp закончил привязку: из ошибки обрыва — код, слова и вид конфликта. Обрыв посреди работы приходит узлом
 * stream:error с <conflict type="device_removed">, отказ при входе — «Connection Failure» с полями reason и location.
 * Номеров и ключей в ответе нет: он уходит на сервер и в журнал.
 */
const word = (v, n) => String(v ?? '').replace(/[^\p{L}\p{N}_ .():-]+/gu, ' ').replace(/\d{7,}/g, '…').trim().slice(0, n);

export function unlinkReason(error, now = new Date()) {
  const data = error?.data || {};
  const nodes = Array.isArray(data.content) ? data.content : [];
  const conflict = nodes.find((n) => n?.tag === 'conflict');
  return {
    at: now.toISOString(),
    code: Number(error?.output?.statusCode) || null,
    type: word(conflict?.attrs?.type || nodes[0]?.tag || '', 40),
    reason: word([error?.message, data.reason && `reason ${data.reason}`, data.location && `location ${data.location}`].filter(Boolean).join(', '), 120)
  };
}
