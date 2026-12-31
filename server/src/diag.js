/**
 * ============================================================================
 * Служебная диагностика для разработчика (только чтение)
 * ============================================================================
 * Адреса — только на домене бота (bot.jetmobility.org), с ключом DIAG_TOKEN
 * из /opt/kokon/.env в заголовке «Authorization: Bearer …». Нет ключа на
 * сервере — адресов как будто нет (404). Ничего не меняют.
 *   GET /diag/status                        — версия, WhatsApp-бот, наблюдатель, группы
 *   GET /diag/logs?service=bot|wabot|observer&minutes=60&q=текст&limit=500
 *   GET /diag/requests?limit=10             — последние заявки: кто и как взял
 *   GET /diag/chat?key=wa:66…               — состояние диалога бота с клиентом
 *   GET /diag/chats?hours=24&limit=30       — переписки клиентов с ботом за последние часы (только текст;
 *                                             имена, телефоны и номера в тексте скрыты)
 *   GET /diag/media?days=60&kind=issue&q=текст&limit=50 — фото наблюдателя (список)
 *   GET /diag/media/file?id=N               — само фото (для поиска образцов документов)
 *   GET /diag/portal?path=/fleet&…          — любой раздел портала только для чтения (как у админа): данные целиком,
 *                                             файлы (PDF, фото, копия базы) — как есть. Запись в базу во время
 *                                             такого запроса пропускается (readOnlyView.js). Закрыты только ключи
 *                                             доступа: их в портале нет (лишь «задан / не задан»), а похожие на
 *                                             ключ значения скрываются (hideKeys)
 *   GET /diag/portal?path=/op/free&as=почта|имя|№ — то же, «как сотрудник»: его права и его данные
 * ============================================================================
 */

import fs from 'node:fs';
import crypto from 'node:crypto';
import { config } from './config.js';
import { sendJson } from './http.js';
import * as db from './db.js';
import { LOG_FILE } from './logCapture.js';
import { wabotStatus, wabotSettings } from './wabot.js';
import { observerStatus } from './journal/observer.js';
import { getStaffChatId } from './staff.js';
import { version } from './serverStats.js';
import { mediaFile } from './journal/journal.js';
import { developerGet } from './staffPortal.js';
import { listChats, chatView, messagesOf } from './botChats.js';

const TOKEN = process.env.DIAG_TOKEN || '';
const botHost = (() => { try { return new URL(config.publicBaseUrl).host.toLowerCase(); } catch { return ''; } })();
const hits = [];

function allowed(req) {
  const given = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  const expected = Buffer.from(TOKEN);
  return TOKEN.length >= 16 && given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/** Не чаще 60 запросов в минуту — на случай подбора ключа */
function tooMany() {
  const now = Date.now();
  while (hits.length && now - hits[0] > 60000) hits.shift();
  hits.push(now);
  return hits.length > 60;
}

const sendText = (res, text) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
};

/** Строки журнала сервера за последние minutes минут (с подстрокой q) */
function serverLog(minutes, q, limit) {
  const since = new Date(Date.now() - minutes * 60000).toISOString();
  const lines = [];
  for (const file of [`${LOG_FILE}.1`, LOG_FILE]) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    // Продолжение многострочной записи начинается с пробелов — держится своей записи
    for (const entry of text.split(/\n(?=\d{4}-\d{2}-\d{2}T)/)) {
      if (entry.slice(0, 24) >= since && (!q || entry.toLowerCase().includes(q))) lines.push(entry.trimEnd());
    }
  }
  return lines.slice(-limit).join('\n');
}

async function containerLog(base, minutes, q, limit) {
  try {
    const response = await fetch(`${base}/logs?minutes=${minutes}`, {
      headers: { 'X-Internal-Secret': config.internal.secret }, signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) return `(не отвечает: HTTP ${response.status})`;
    const lines = (await response.text()).split('\n').filter((l) => l && (!q || l.toLowerCase().includes(q)));
    return lines.slice(-limit).join('\n');
  } catch (err) {
    return `(не отвечает: ${err.message})`;
  }
}

/* ------------------------------------------ Скрыть ключи доступа (портал разработчику) */

// Ключи, по имени поля: пароль, секрет, закрытый ключ, токен бота / API
const SECRET_KEY = /secret|password|passwd|private_?key|api_?key|apikey|auth_?token|access_?token|bot_?token|^token$|vapid_?priv|credential/i;
// Ключи по виду значения, где бы они ни стояли
const SECRET_VALUE = /\bsk-ant-[\w-]{8,}|\bsk-[A-Za-z0-9]{20,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bxox[abp]-[\w-]{10,}|\bAIza[\w-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|\b\d{8,10}:[\w-]{30,}/g;

/** Ответ портала разработчику: всё как есть, кроме ключей доступа */
export function hideKeys(value, key = '') {
  if (Array.isArray(value)) return value.map((x) => hideKeys(x, key));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = hideKeys(v, k);
    return out;
  }
  if (typeof value !== 'string' || !value) return value;
  if (SECRET_KEY.test(key)) return '•••';
  return value.replace(SECRET_VALUE, '•••');
}

/* ------------------------------------------ Скрыть личные данные клиентов */

// Ключи с личными данными — значение скрываем целиком
const PERSONAL_KEY = /phone|email|telegram|whatsapp|passport|licen[cs]e|address|birth|contact|clientName|client_name|renter|fullName|full_name|driver|chat_?id|jid/i;
// Внутри этих ключей (клиент, арендатор…) скрываем и имя
const CLIENT_KEY = /client|renter|customer|holder|person|investor|^chats?$/i;   // chat(s) — диалоги бота с клиентами
const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;

/** «Oleg Petrov» → «O•••»; номер — без последних 4 цифр */
function hide(value) {
  const s = String(value);
  if (!s.trim()) return s;
  if ((s.match(/\d/g) || []).length >= 7 && !/\p{L}{3}/u.test(s)) return mask(s);
  return `${[...s.trim()][0]}•••`;
}

/** Свободный текст: телефоны, почта и строки «Contact: …» */
function maskText(s) {
  return s
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '•@•')
    .replace(/((?:contact|контакт|client|клиент|customer)\s*:\s*)[^\n]*/gi, '$1•••')
    .replace(/\+?\d[\d\s()-]{6,}\d/g, (m) => (ISO_DAY.test(m) || (m.match(/\d/g) || []).length < 8 ? m : mask(m)));
}

/** Ответ портала без личных данных клиентов */
export function scrub(value, key = '', inClient = false) {
  if (Array.isArray(value)) return value.map((x) => scrub(x, key, inClient));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = scrub(v, k, inClient || CLIENT_KEY.test(k));
    return out;
  }
  if (typeof value !== 'string') return value;
  if (PERSONAL_KEY.test(key) || (inClient && (/name|^client$|^renter$|^who$/i.test(key)))) return hide(value);
  return maskText(value);
}

/** Номер без последних 4 цифр: «+66 81 999 0000» → «+•• •• ••• 0000» */
function mask(phone) {
  if (!phone) return null;
  const text = String(phone);
  const total = (text.match(/\d/g) || []).length;
  let i = 0;
  return text.replace(/\d/g, (d) => (++i <= total - 4 ? '•' : d));
}

export async function handleDiag(req, res, url) {
  const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
  if (!TOKEN || req.method !== 'GET' || (botHost && host !== botHost && host !== 'localhost' && host !== '127.0.0.1')) {
    return sendJson(res, 404, { error: 'Not found' });
  }
  if (tooMany()) return sendJson(res, 429, { error: 'too_many_requests' });
  if (!allowed(req)) return sendJson(res, 404, { error: 'Not found' });

  const minutes = Math.min(7 * 24 * 60, Math.max(1, Number(url.searchParams.get('minutes')) || 60));
  const limit = Math.min(5000, Math.max(1, Number(url.searchParams.get('limit')) || 500));
  const q = String(url.searchParams.get('q') || '').toLowerCase().slice(0, 100);

  switch (url.pathname) {
    case '/diag/status':
      return sendJson(res, 200, {
        version: version.commit, uptimeSeconds: Math.round(process.uptime()),
        telegramGroupBound: Boolean(getStaffChatId()),
        wabot: { ...wabotStatus(), settings: wabotSettings() },
        observer: observerStatus()
      });
    case '/diag/logs': {
      const service = url.searchParams.get('service') || 'bot';
      if (service === 'bot') return sendText(res, serverLog(minutes, q, limit));
      if (service === 'wabot') return sendText(res, await containerLog(config.internal.wabotUrl, minutes, q, limit));
      if (service === 'workphone') return sendText(res, await containerLog(config.internal.workUrl, minutes, q, limit));
      if (service === 'observer') return sendText(res, await containerLog(config.internal.observerUrl, minutes, q, limit));
      return sendJson(res, 400, { error: 'unknown_service' });
    }
    case '/diag/requests': {
      const rows = db.raw.prepare('SELECT * FROM requests ORDER BY id DESC LIMIT ?').all(Math.min(50, limit));
      return sendJson(res, 200, rows.map((r) => ({
        id: r.id, createdAt: r.created_at, channel: r.channel, status: r.status, lang: r.lang,
        client: r.client_name, phone: mask(r.client_phone), clientChat: r.client_chat_id ? mask(r.client_chat_id.split('@')[0]) + (r.client_chat_id.includes('@') ? `@${r.client_chat_id.split('@')[1]}` : '') : null,
        takenById: r.taken_by_id, takenByName: r.taken_by_name, takenAt: r.taken_at, declinedBy: r.declined_by || null,
        sourceRef: r.source_ref, heardFrom: r.heard_from,
        inTelegram: Boolean(r.staff_message_id), inWhatsAppGroup: Boolean(r.wa_group_message_id)
      })));
    }
    case '/diag/chat': {
      const key = String(url.searchParams.get('key') || '');
      if (!/^(wa|tg):/.test(key)) return sendJson(res, 400, { error: 'bad_key' });
      const setting = (k) => db.getSetting(k);
      const choices = db.raw.prepare('SELECT options, at FROM wa_choices WHERE chat_key = ?').get(key) || null;
      const ref = db.raw.prepare('SELECT * FROM chat_refs WHERE chat_key = ?').get(key) || null;
      return sendJson(res, 200, {
        key, language: db.getChatLanguage(key), session: db.getSession(key), pausedUntil: setting(`pause:${key}`) || null,
        pendingChoices: choices, source: ref
      });
    }
    case '/diag/chats': {
      // Переписки клиентов с ботом: кто писал (client / bot / manager), когда и что — без имён и номеров
      const hours = Math.min(168, Math.max(1, Number(url.searchParams.get('hours')) || 24));
      const since = new Date(Date.now() - hours * 3600000).toISOString();
      const chats = listChats(500).filter((c) => c.last_at >= since).slice(0, Math.min(60, limit));
      return sendJson(res, 200, scrub({
        since,
        chats: chats.map((c) => ({
          ...chatView(c),
          messages: messagesOf(c.chat_key, 150).filter((m) => m.at >= since).map((m) => ({ at: m.at, from: m.who, by: m.by, text: m.text, media: m.media, ...(m.deleted ? { deleted: m.deleted } : {}) }))
        }))
      }));
    }
    case '/diag/media': {
      // Список фото из рабочей группы: когда, к какому отчёту, начало подписи
      const days = Math.min(400, Math.max(1, Number(url.searchParams.get('days')) || 60));
      const kind = String(url.searchParams.get('kind') || '').replace(/[^a-z_]/g, '').slice(0, 30);
      const since = new Date(Date.now() - days * 86400000).toISOString();
      const rows = db.raw.prepare(`
        SELECT m.id, m.created_at, m.mime, m.bytes, m.sensitive, m.report_id,
               w.ts, w.kind, w.text, r.kind AS report_kind, r.text AS report_text
        FROM wa_media m
        LEFT JOIN wa_messages w ON w.id = m.message_id
        LEFT JOIN wa_messages r ON r.id = m.report_id
        WHERE COALESCE(w.ts, m.created_at) >= ?
        ORDER BY m.id DESC`).all(since);
      const list = rows
        .filter((r) => !kind || r.kind === kind || r.report_kind === kind)
        .filter((r) => !q || `${r.text || ''} ${r.report_text || ''}`.toLowerCase().includes(q))
        .slice(0, Math.min(200, limit))
        .map((r) => ({
          id: r.id, ts: r.ts || r.created_at, mime: r.mime, kb: Math.round((r.bytes || 0) / 1024),
          kind: r.report_kind || r.kind || null, sensitive: Boolean(r.sensitive),
          text: String(r.report_text || r.text || '').replace(/\+?\d[\d\s-]{7,}\d/g, '…').slice(0, 120)
        }));
      return sendJson(res, 200, list);
    }
    case '/diag/portal': {
      // Любой раздел портала на чтение; as — «смотреть как сотрудник»
      const params = [...url.searchParams].filter(([k]) => k !== 'path' && k !== 'as');
      const out = await developerGet(String(url.searchParams.get('path') || ''), params, { as: url.searchParams.get('as') || '' });
      if (!out.buffer) return sendJson(res, out.status, hideKeys(out.json));
      res.writeHead(out.status, {
        'Content-Type': out.type, 'Content-Length': out.buffer.length, 'Cache-Control': 'no-store',
        ...(out.disposition ? { 'Content-Disposition': out.disposition } : {})
      });
      return res.end(out.buffer);
    }
    case '/diag/media/file': {
      const file = mediaFile(url.searchParams.get('id'));
      if (!file) return sendJson(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': file.mime || 'image/jpeg', 'Cache-Control': 'no-store' });
      return fs.createReadStream(file.path).pipe(res);
    }
    default:
      return sendJson(res, 404, { error: 'Not found' });
  }
}
