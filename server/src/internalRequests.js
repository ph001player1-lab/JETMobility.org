/**
 * ============================================================================
 * Внутренние заявки — от коллег и руководства (вкладка «Заявки», рядом с клиентскими)
 * ============================================================================
 * Что сделать, кому, срок, важность. Этапы — как у клиентских: new (новая) →
 * work (в работе) → done (выполнена); lost — отменена.
 * Кто что видит: сотрудник — свои (ему назначили или он поставил); владелец и
 * админ — все и могут править. Менять заявку (текст, кому, срок) — тот, кто
 * поставил, и владелец/админ; вести (в работу, готово) — исполнитель.
 * Исполнителю — личное сообщение в Telegram (если в «Доступах» указан его
 * Telegram); готово или отменено — сообщение тому, кто поставил.
 * Отдельная таблица: в статистику клиентских заявок, маркетинг и игру не попадает.
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { activeStaff } from './access.js';
import { findStaff } from './staffUsers.js';
import { config } from './config.js';
import { telegramEnabled, sendMessage } from './telegram/api.js';
import { escapeHtml } from './format.js';
import { g } from './groupTexts.js';
import { getStaffChatId, sendToStaffGroup } from './staff.js';
import { wabotSend, wabotStatus } from './wabot.js';

export const TASK_STAGES = ['new', 'work', 'done', 'lost'];
export const PRIORITIES = ['normal', 'high', 'urgent'];

db.raw.exec(`
  CREATE TABLE IF NOT EXISTS internal_requests (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at       TEXT NOT NULL,
    created_by_email TEXT NOT NULL,
    created_by_name  TEXT,
    assignee_email   TEXT,
    assignee_name    TEXT,
    title            TEXT NOT NULL,
    details          TEXT,
    due              TEXT,
    priority         TEXT NOT NULL DEFAULT 'normal',
    stage            TEXT NOT NULL DEFAULT 'new',
    stage_at         TEXT,
    stage_by         TEXT,
    updated_at       TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS internal_notes (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id   INTEGER NOT NULL,
    at        TEXT NOT NULL,
    by_email  TEXT,
    by_name   TEXT,
    kind      TEXT NOT NULL,
    text      TEXT
  );
  CREATE INDEX IF NOT EXISTS internal_notes_task ON internal_notes (task_id);
`);

const q = {
  get: db.raw.prepare('SELECT * FROM internal_requests WHERE id = ?'),
  recent: db.raw.prepare("SELECT * FROM internal_requests WHERE stage IN ('new', 'work') OR updated_at >= ? ORDER BY id DESC LIMIT 300"),
  insert: db.raw.prepare(`INSERT INTO internal_requests (created_at, created_by_email, created_by_name, assignee_email, assignee_name, title, details, due, priority, stage, stage_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)`),
  update: db.raw.prepare('UPDATE internal_requests SET assignee_email = ?, assignee_name = ?, title = ?, details = ?, due = ?, priority = ?, updated_at = ? WHERE id = ?'),
  stage: db.raw.prepare('UPDATE internal_requests SET stage = ?, stage_at = ?, stage_by = ?, updated_at = ? WHERE id = ?'),
  notes: db.raw.prepare('SELECT * FROM internal_notes WHERE task_id = ? ORDER BY id'),
  note: db.raw.prepare('INSERT INTO internal_notes (task_id, at, by_email, by_name, kind, text) VALUES (?, ?, ?, ?, ?, ?)')
};

const now = () => new Date().toISOString();
const nameOf = (staff) => String(staff.name || staff.email || '').slice(0, 80);
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const boss = (staff) => isOwnerOrAdmin(staff);

/** Кому можно поставить: сотрудники из «Доступов» и главные админы */
export function assignees() {
  const list = new Map();
  for (const email of config.staff.extraEmails) list.set(email, { email, name: email });
  for (const s of activeStaff()) if (s.email) list.set(s.email, { email: s.email, name: s.name || s.email, id: s.id });
  return [...list.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Видит ли сотрудник заявку: свою (назначили / поставил) — да; владелец и админ — все */
const visible = (row, staff) => boss(staff) || row.assignee_email === staff.email || row.created_by_email === staff.email;

function rights(row, staff) {
  const own = row.created_by_email === staff.email;
  const mine = row.assignee_email === staff.email;
  const open = row.stage === 'new' || row.stage === 'work';
  return {
    edit: open && (boss(staff) || own),
    start: row.stage === 'new' && (mine || boss(staff)),
    done: open && (mine || own || boss(staff)),
    cancel: open && (own || boss(staff)),
    reopen: !open && (own || mine || boss(staff)),
    comment: true,
    move: boss(staff) || own || mine
  };
}

export function taskView(row, staff) {
  return {
    id: row.id, internal: true, createdAt: row.created_at, from: row.created_by_name || row.created_by_email, fromEmail: row.created_by_email,
    to: row.assignee_name || row.assignee_email || null, toEmail: row.assignee_email || null,
    title: row.title, details: row.details || '', due: row.due || null, priority: row.priority, stage: row.stage, stageAt: row.stage_at,
    mine: row.assignee_email === staff.email, own: row.created_by_email === staff.email,
    notes: q.notes.all(row.id).map((n) => ({ at: n.at, by: n.by_name || n.by_email, kind: n.kind, text: n.text || '' })),
    actions: rights(row, staff)
  };
}

/** Внутренние заявки, которые видит сотрудник: открытые и закрытые за последние 30 дней */
export function tasksFor(staff) {
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  return q.recent.all(since).filter((r) => visible(r, staff)).map((r) => taskView(r, staff));
}

/** Новых (ещё не взятых) мне — для значка на вкладке */
export const myNewTasks = (staff) => q.recent.all(now()).filter((r) => r.stage === 'new' && r.assignee_email === staff.email).length;

/* ------------------------------------------------------------ Оповещения */

/**
 * Куда сообщать о внутренних заявках («Настройки» → «Внутренние заявки»):
 *   dm — лично в Telegram исполнителю (и тому, кто поставил, когда готово);
 *   tg — в рабочую группу Telegram; wa — в рабочую группу WhatsApp (группа заявок).
 * В группы — новая заявка, смена исполнителя, «выполнена», «отменена» (комментарии — только лично).
 */
const NOTIFY_KEY = 'tasks.notify';
export function taskNotify() {
  let saved = {};
  try { saved = JSON.parse(db.getSetting(NOTIFY_KEY) || '{}') || {}; } catch { /* по умолчанию */ }
  return { dm: saved.dm !== false, tg: saved.tg === true, wa: saved.wa === true };
}
export function saveTaskNotify(input) {
  const cur = taskNotify();
  const next = { dm: input.dm === undefined ? cur.dm : Boolean(input.dm), tg: input.tg === undefined ? cur.tg : Boolean(input.tg), wa: input.wa === undefined ? cur.wa : Boolean(input.wa) };
  db.setSetting(NOTIFY_KEY, JSON.stringify(next));
  return next;
}

/** Сообщение (HTML Telegram) — в выбранные рабочие группы */
async function tellGroups(html) {
  const n = taskNotify();
  const text = `${html}\n\n${g('task.open', { link: staffLink() })}`;
  if (n.tg && telegramEnabled && getStaffChatId()) {
    await sendToStaffGroup(text, { disable_web_page_preview: true }).catch((err) => console.error('Internal request: Telegram group failed:', err.message));
  }
  const groupId = wabotStatus().groupId;
  if (n.wa && groupId && wabotStatus().connected) {
    const wa = text.replace(/<b>([\s\S]*?)<\/b>/g, '*$1*').replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    await wabotSend(groupId, wa).catch((err) => console.error('Internal request: WhatsApp group failed:', err.code || err.message));
  }
}

const staffLink = () => `${config.staff.url}/#requests`;

async function tell(email, text) {
  if (!telegramEnabled || !email || !taskNotify().dm) return;
  const who = await findStaff(email).catch(() => null);
  if (!who?.telegramId) return;
  await sendMessage(who.telegramId, `${text}\n\n${g('task.open', { link: staffLink() })}`, { disable_web_page_preview: true })
    .catch((err) => console.error(`Internal request: Telegram to ${email} failed:`, err.message));
}

const dueText = (due) => (due ? due.replace(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?.*$/, (m, y, mo, d, tm) => `${d}.${mo}${tm ? ` ${tm}` : ''}`) : '');

async function tellAssignee(row) {
  const text = g('task.new', {
    id: row.id, from: escapeHtml(row.created_by_name || row.created_by_email), title: escapeHtml(row.title),
    due: row.due ? g('task.due', { due: dueText(row.due) }) : '', priority: row.priority === 'urgent' ? g('task.urgent') : row.priority === 'high' ? g('task.high') : ''
  });
  // В группы — с исполнителем: «→ Николай»
  await tellGroups(`${text}${row.assignee_name ? `\n→ <b>${escapeHtml(row.assignee_name)}</b>` : ''}`);
  if (!row.assignee_email || row.assignee_email === row.created_by_email) return;
  await tell(row.assignee_email, text);
}

/* ------------------------------------------------------------ Изменения */

export class TaskError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}

function input(body) {
  const title = clean(body.title, 200);
  if (title.length < 3) throw new TaskError('title_required');
  const due = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(String(body.due || '')) ? String(body.due) : null;
  const assignee = String(body.assigneeEmail || '').trim().toLowerCase();
  const person = assignee ? assignees().find((a) => a.email === assignee) : null;
  if (assignee && !person) throw new TaskError('bad_assignee');
  return { title, details: clean(body.details, 3000), due, priority: PRIORITIES.includes(body.priority) ? body.priority : 'normal', person };
}

/** Создать внутреннюю заявку (из портала или от помощника) */
export async function createTask(staff, body) {
  const v = input(body);
  const at = now();
  const { lastInsertRowid } = q.insert.run(at, staff.email, nameOf(staff), v.person?.email || null, v.person?.name || null, v.title, v.details || null, v.due, v.priority, at, at);
  const row = q.get.get(Number(lastInsertRowid));
  q.note.run(row.id, at, staff.email, nameOf(staff), 'create', v.person ? v.person.name : null);
  console.log(`Internal request T-${row.id} by ${staff.email} → ${row.assignee_email || 'nobody'}`);
  await tellAssignee(row);
  return row;
}

function rowFor(staff, id) {
  const row = q.get.get(Number(id) || 0);
  if (!row || !visible(row, staff)) throw new TaskError('not_found', 404);
  return row;
}

export async function updateTask(staff, body) {
  const row = rowFor(staff, body.id);
  if (!rights(row, staff).edit) throw new TaskError('read_only', 403);
  const v = input(body);
  q.update.run(v.person?.email || null, v.person?.name || null, v.title, v.details || null, v.due, v.priority, now(), row.id);
  q.note.run(row.id, now(), staff.email, nameOf(staff), 'edit', null);
  const fresh = q.get.get(row.id);
  if (fresh.assignee_email !== row.assignee_email) await tellAssignee(fresh);
  return fresh;
}

export async function stageTask(staff, body) {
  const row = rowFor(staff, body.id);
  const stage = TASK_STAGES.includes(body.stage) ? body.stage : null;
  if (!stage) throw new TaskError('bad_stage');
  const r = rights(row, staff);
  // В работу / в новые — исполнитель, поставивший, владелец и админ; готово — они же; отменить — поставивший и владелец/админ
  const allowed = stage === 'done' ? r.done || (r.move && row.stage !== 'done') : stage === 'lost' ? r.cancel || (boss(staff) && row.stage !== 'lost') : r.move;
  if (!allowed) throw new TaskError('not_yours', 403);
  const note = clean(body.note, 500);
  q.stage.run(stage, now(), nameOf(staff), now(), row.id);
  q.note.run(row.id, now(), staff.email, nameOf(staff), `stage_${stage}`, note || null);
  console.log(`Internal request T-${row.id}: ${row.stage} → ${stage} by ${staff.email}`);
  // Готово или отменено — в выбранные группы и лично тому, кто поставил (если это не он сам)
  if (stage === 'done' || stage === 'lost') {
    const text = g(stage === 'done' ? 'task.done' : 'task.cancelled', {
      id: row.id, who: escapeHtml(nameOf(staff)), title: escapeHtml(row.title), note: note ? `\n«${escapeHtml(note)}»` : ''
    });
    await tellGroups(text);
    if (row.created_by_email !== staff.email) await tell(row.created_by_email, text);
  }
  return q.get.get(row.id);
}

export async function commentTask(staff, body) {
  const row = rowFor(staff, body.id);
  const text = clean(body.text, 2000);
  if (!text) throw new TaskError('empty');
  q.note.run(row.id, now(), staff.email, nameOf(staff), 'comment', text);
  // Комментарий — второй стороне (исполнителю или тому, кто поставил)
  const other = staff.email === row.assignee_email ? row.created_by_email : row.assignee_email;
  if (other && other !== staff.email) await tell(other, g('task.comment', { id: row.id, who: escapeHtml(nameOf(staff)), text: escapeHtml(text.slice(0, 500)) }));
  return row;
}

/* ------------------------------------------------------------ API */

async function handle(res, fn) {
  try {
    const row = await fn();
    sendJson(res, 200, { ok: true, id: row?.id || null });
  } catch (err) {
    if (err instanceof TaskError) return sendJson(res, err.status, { error: err.code });
    throw err;
  }
}

/** GET /api/staff/tasks — мои внутренние заявки (владелец/админ — все) и кому можно поставить */
export async function tasksRoute(staff, req, res) {
  sendJson(res, 200, { tasks: tasksFor(staff), assignees: assignees(), me: staff.email, all: boss(staff) });
}
export const tasksSave = async (staff, req, res) => { const body = await readJson(req, 32 * 1024); return handle(res, () => (body.id ? updateTask(staff, body) : createTask(staff, body))); };
export const tasksStage = async (staff, req, res) => { const body = await readJson(req, 16 * 1024); return handle(res, () => stageTask(staff, body)); };
/** GET|POST /api/staff/settings/tasks — куда сообщать о внутренних заявках (админ) */
export async function tasksNotifyRoute(staff, req, res) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'admin_only');
  if (req.method === 'POST') {
    const body = await readJson(req);
    const saved = saveTaskNotify(body);
    console.log(`Internal requests notifications by ${staff.email}: ${JSON.stringify(saved)}`);
  }
  const wa = wabotStatus();
  sendJson(res, 200, { ...taskNotify(), tgGroup: Boolean(telegramEnabled && getStaffChatId()), waGroup: wa.groupSubject || null, waConnected: Boolean(wa.connected) });
}

export const tasksComment = async (staff, req, res) => { const body = await readJson(req, 16 * 1024); return handle(res, () => commentTask(staff, body)); };
