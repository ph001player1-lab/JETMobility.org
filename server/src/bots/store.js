import { raw, getSetting, setSetting, getRequest } from '../db.js';
import { HttpError } from '../http.js';

raw.exec(`
  CREATE TABLE IF NOT EXISTS bot_threads (
    id INTEGER PRIMARY KEY, role TEXT NOT NULL, channel TEXT NOT NULL, address TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '', manager TEXT, manager_name TEXT, epoch INTEGER NOT NULL DEFAULT 0,
    waiting_since INTEGER, updated INTEGER NOT NULL, UNIQUE(role,channel,address)
  );
  CREATE TABLE IF NOT EXISTS bot_events (
    id INTEGER PRIMARY KEY, thread INTEGER NOT NULL, ts INTEGER NOT NULL, author TEXT NOT NULL,
    label TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL, meta TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS bot_events_thread ON bot_events(thread,id);
  CREATE TABLE IF NOT EXISTS bot_actions (
    id INTEGER PRIMARY KEY, thread INTEGER NOT NULL, request INTEGER, title TEXT NOT NULL,
    due INTEGER NOT NULL, owner TEXT NOT NULL, reminder TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open'
  );
  CREATE TABLE IF NOT EXISTS bot_visits (request INTEGER PRIMARY KEY,thread INTEGER NOT NULL,at INTEGER NOT NULL,place TEXT NOT NULL,kind TEXT NOT NULL,action INTEGER);
  CREATE TABLE IF NOT EXISTS bot_notified (issue TEXT, recipient TEXT, ts INTEGER, PRIMARY KEY(issue,recipient));
  CREATE TABLE IF NOT EXISTS bot_versions (id INTEGER PRIMARY KEY, ts INTEGER, editor TEXT, settings TEXT);
`);

export const defaults = {
  telegram: false,
  whatsapp: false,
  wabot: false,
  notifyOwner: true,
  workStart: 10,
  workEnd: 19,
  retentionDays: 90,
  monitor: false,
  newWarn: 15,
  newLate: 30,
  replyWarn: 30,
  replyLate: 120,
  actionWarn: 15,
  actionLate: 30,
  visitLead: 60,
  urgent: 5,
  reportHour: 20,
  tolerance: 0,
  tone: '',
  help: '',
  financeGroup: '',
};
export const settings = () => ({ ...defaults, ...JSON.parse(getSetting('bots.settings') || '{}') });
export function validateSettings(patch) {
  const next = settings();
  for (const [k, v] of Object.entries(patch)) {
    if (!Object.hasOwn(defaults, k) || typeof v !== typeof defaults[k])
      throw new HttpError(400, 'bad_setting');
    if (typeof v === 'number' && (!Number.isInteger(v) || v < 0 || v > (k === 'reportHour' ? 23 : 10080)))
      throw new HttpError(400, 'bad_setting');
    next[k] = typeof v === 'string' ? v.trim().slice(0, 4000) : v;
  }
  if (next.workStart >= next.workEnd || next.workEnd > 24 || next.retentionDays < 1)
    throw new HttpError(400, 'bad_schedule');
  if (next.newLate < next.newWarn || next.replyLate < next.replyWarn)
    throw new HttpError(400, 'bad_deadlines');
  return next;
}
export function saveSettings(patch, editor) {
  const next = validateSettings(patch);
  const json = JSON.stringify(next);
  raw.exec('BEGIN IMMEDIATE');
  try {
    setSetting('bots.settings', json);
    raw.prepare('INSERT INTO bot_versions(ts,editor,settings) VALUES(?,?,?)').run(Date.now(), editor, json);
    raw.exec('COMMIT');
  } catch (err) {
    raw.exec('ROLLBACK');
    throw err;
  }
  return next;
}
export function thread(role, channel, address, name = '') {
  raw
    .prepare(
      `INSERT INTO bot_threads(role,channel,address,name,updated) VALUES(?,?,?,?,?)
    ON CONFLICT(role,channel,address) DO UPDATE SET name=CASE WHEN excluded.name!='' THEN excluded.name ELSE name END`,
    )
    .run(role, channel, String(address), name, Date.now());
  return raw
    .prepare('SELECT * FROM bot_threads WHERE role=? AND channel=? AND address=?')
    .get(role, channel, String(address));
}
export const getThread = (id) => raw.prepare('SELECT * FROM bot_threads WHERE id=?').get(id);
export const channelOf = (chat) =>
  chat.channel === 'whatsapp' && String(chat.id).includes('@') ? 'wabot' : chat.channel;
export const clientThread = (chat) => thread('client', channelOf(chat), chat.id, chat.name || '');
export function requestThread(id) {
  const r = getRequest(id);
  if (!r?.client_chat_id || !['whatsapp', 'telegram'].includes(r.channel))
    throw new HttpError(404, 'no_chat');
  return clientThread({ channel: r.channel, id: r.client_chat_id, name: r.client_name });
}
export function event(id, author, label, body, status = 'ok', meta = {}) {
  const now = Date.now();
  if (author === 'ai') meta.version = raw.prepare('SELECT max(id) AS id FROM bot_versions').get().id || 0;
  const result = raw
    .prepare('INSERT INTO bot_events(thread,ts,author,label,body,status,meta) VALUES(?,?,?,?,?,?,?)')
    .run(id, now, author, label, String(body || '').slice(0, 20000), status, JSON.stringify(meta));
  raw.prepare('UPDATE bot_threads SET updated=? WHERE id=?').run(now, id);
  if (author === 'client')
    raw.prepare('UPDATE bot_threads SET waiting_since=coalesce(waiting_since,?) WHERE id=?').run(now, id);
  return Number(result.lastInsertRowid);
}
export const history = (id, limit = 100, before = Number.MAX_SAFE_INTEGER) =>
  raw
    .prepare('SELECT * FROM bot_events WHERE thread=? AND id<? ORDER BY id DESC LIMIT ?')
    .all(id, before, limit)
    .reverse();
export const finishSend = (id, status) =>
  raw.prepare('UPDATE bot_events SET status=? WHERE id=?').run(status, id);
export async function deliver(t, who, label, body, send) {
  const id = event(t.id, who, label, body, 'sending');
  try {
    await send();
    finishSend(id, 'sent');
    raw
      .prepare(
        `UPDATE bot_threads SET waiting_since=(SELECT min(ts) FROM bot_events WHERE thread=? AND author='client'
      AND id>(SELECT max(id) FROM bot_events WHERE thread=? AND author IN ('manager','ai') AND status='sent')) WHERE id=?`,
      )
      .run(t.id, t.id, t.id);
    return true;
  } catch (err) {
    finishSend(id, err.code === 'handoff_cancelled' ? 'cancelled' : 'failed');
    if (err.code === 'handoff_cancelled') return false;
    err.deliveryFailed = true;
    throw err;
  }
}
export function canAuto(t) {
  const current = getThread(t.id);
  return current && !current.manager && current.epoch === t.epoch;
}
export const relevantHistory = (id) =>
  history(id, 32)
    .filter(
      (e) => ['client', 'ai', 'manager', 'staff'].includes(e.author) && ['ok', 'sent'].includes(e.status),
    )
    .map((e) => ({ who: e.author, text: e.body }));

export function externalReply(chat, body) {
  const t = clientThread(chat);
  raw
    .prepare(
      `UPDATE bot_threads SET manager=coalesce(manager,'external'),manager_name=coalesce(manager_name,'WhatsApp'),
    epoch=epoch+1, waiting_since=NULL WHERE id=?`,
    )
    .run(t.id);
  event(t.id, 'manager', 'Менеджер · WhatsApp', body || '[Вложение]', 'sent');
}

export function heartbeat(channel, connected) {
  const key = 'bots.heartbeat.' + channel,
    previous = JSON.parse(getSetting(key) || 'null'),
    at = Date.now();
  if (!previous || previous.connected !== connected || at - previous.at > 6 * 60000) {
    const t = thread('connection', channel, channel, channel);
    if (previous && at - previous.at > 6 * 60000)
      event(t.id, 'system', 'Перерыв наблюдения', 'Полнота истории за период неизвестна', 'ok', {
        from: previous.at,
        to: at,
      });
    event(t.id, 'system', channel, connected ? 'Подключение активно' : 'Связь потеряна');
  }
  setSetting(key, JSON.stringify({ connected, at }));
}
