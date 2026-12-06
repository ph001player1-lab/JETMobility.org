/**
 * Отправка писем через Resend (https://resend.com/docs/api-reference/emails/send-email).
 * Ключ RESEND_API_KEY — только в /opt/kokon/.env на сервере.
 * Домен отправителя (jetmobility.org) должен быть подтверждён в Resend, а ключ —
 * иметь право отправлять с него.
 */

import { config } from './config.js';
import { timed } from './metrics.js';

export const mailEnabled = Boolean(config.mail.resendApiKey);

// Последнее неудачное письмо (null — следующее ушло) — для окна «Проблемы»
let lastFailure = null;
export const mailFailure = () => lastFailure;

/** to — адрес или список адресов; attachments — [{ filename, content: base64 }] */
export function sendMail(opts) {
  if (!mailEnabled) return Promise.reject(new Error('Mail is not configured: RESEND_API_KEY is not set'));
  // Счётчик схемы: письмо через Resend — вызов, время, ошибка
  return timed('mail', () => sendOnce(opts));
}

async function sendOnce({ to, subject, text, html, attachments }) {
  const response = await fetch(`${config.mail.apiBase}/emails`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.mail.resendApiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ from: config.mail.from, to: Array.isArray(to) ? to : [to], subject, text, html, ...(attachments?.length ? { attachments } : {}) }),
    // Письмо с резервной копией базы — побольше
    signal: AbortSignal.timeout(attachments?.length ? 120000 : 30000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = `Resend failed: HTTP ${response.status} ${data.message || data.name || ''}`.trim();
    lastFailure = { at: new Date().toISOString(), message };
    throw new Error(message);
  }
  lastFailure = null;
  return data;
}
