/**
 * Свои клиенты агента вне офиса — отдельно от agent.js: его используют «Документы» и «＋ Операция»,
 * а agent.js тянет за собой CRM, заявки и Telegram (круговые импорты при старте сервера)
 */
import * as db from './db.js';
import { agentCodes } from './marketing.js';

/** Хвост номера для сравнения: последние 9 цифр (код страны и «0» в начале не мешают) */
export const tail9 = (phone) => {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 6 ? digits.slice(-9) : null;
};

const q = {
  source: db.raw.prepare('SELECT code FROM marketing_sources WHERE id = ?'),
  sourceRequests: db.raw.prepare('SELECT client_phone FROM requests WHERE source_ref IN (SELECT value FROM json_each(?))'),
  ownOps: db.raw.prepare("SELECT form FROM op_drafts WHERE staff_email = ? AND status = 'done'")
};

/**
 * Свои клиенты агента — хвосты их номеров: пришли по его заявкам и ссылкам (источник из «Маркетинга»)
 * или он сам провёл по ним операцию. Чужих клиентов агент в поиске не видит
 */
export function ownClientTails(staff) {
  const out = new Set();
  const code = staff?.sourceId ? q.source.get(Number(staff.sourceId) || 0)?.code : null;
  if (code) for (const r of q.sourceRequests.all(agentCodes(code))) { const t = tail9(r.client_phone); if (t) out.add(t); }
  if (staff?.email) {
    for (const r of q.ownOps.all(staff.email)) {
      let form = null;
      try { form = JSON.parse(r.form); } catch { /* пустая форма */ }
      const t = tail9(form?.clientPhone);
      if (t) out.add(t);
    }
  }
  return out;
}

/** Номер — клиент этого агента? */
export const isOwnClient = (staff, phone, tails = ownClientTails(staff)) => {
  const t = tail9(phone);
  return Boolean(t && tails.has(t));
};
