import fs from 'node:fs/promises';
import * as db from '../db.js';
import { roleOf, can } from '../roles.js';
import { activeStaff } from '../access.js';
import { HttpError, readJson, sendJson } from '../http.js';
import {
  settings,
  saveSettings,
  validateSettings,
  thread,
  getThread,
  requestThread,
  history,
  event,
  deliver,
} from './store.js';
import { help, getFile, filePath } from './helper.js';
import { issues, sendClient } from './monitor.js';
import { dailyReports, monthComparison } from './finance.js';
import { askRental, suggestFollowup } from './rental.js';
import { observerStatus, observerCall } from '../journal/observer.js';
import { wabotStatus, wabotSettings } from '../wabot.js';
import { whatsappStatus } from '../whatsapp/webhook.js';
import { telegramBotUsername } from '../telegram/api.js';
import { createTicketFromBody } from '../tickets.js';

const sql = db.raw;
const supervisor = (s) => ['admin', 'owner'].includes(roleOf(s));
const operator = (s) => can(s, 'bots.operate');
const check = (ok, code = 'forbidden') => {
  if (!ok) throw new HttpError(403, code);
};
const nonempty = (str) => {
  const v = String(str || '').trim();
  if (!v || v.length > 3500) throw new HttpError(400, 'bad_text');
  return v;
};
const number = (value, def) =>
  Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : def;
const managers = () =>
  activeStaff()
    .filter((s) => s.email && operator({ role: s.roleId }))
    .map((s) => ({ email: s.email, name: s.name }));
function accessible(staff, t) {
  if (!t) throw new HttpError(404, 'chat_not_found');
  check(
    supervisor(staff) ||
      (t.role === 'client' && operator(staff)) ||
      (t.role === 'staff' && t.address.startsWith(staff.email + '/')),
  );
  return t;
}
function linked(t) {
  return sql
    .prepare(
      'SELECT id,created_at,status,archived_at FROM requests WHERE channel=? AND client_chat_id=? ORDER BY id DESC',
    )
    .all(t.channel === 'wabot' ? 'whatsapp' : t.channel, t.address);
}
function detail(staff, t, before) {
  accessible(staff, t);
  return {
    thread: t,
    history: history(t.id, 100, number(before, Number.MAX_SAFE_INTEGER)),
    requests: t.role === 'client' ? linked(t) : [],
    visits: sql.prepare('SELECT * FROM bot_visits WHERE thread=? ORDER BY at').all(t.id),
    actions: sql
      .prepare(
        "SELECT * FROM bot_actions WHERE thread=? AND status IN ('open','failed','missed') ORDER BY due",
      )
      .all(t.id),
    mine: t.manager === staff.email,
    canManage: operator(staff),
    admin: supervisor(staff),
  };
}
async function act(staff, b) {
  const t = accessible(staff, getThread(number(b.thread, 0)));
  if (b.op === 'review') {
    check(supervisor(staff));
    const r = sql
      .prepare(
        "UPDATE bot_events SET status='reviewed' WHERE thread=? AND id=? AND status IN ('failed','uncertain')",
      )
      .run(t.id, b.event);
    if (!r.changes) throw new HttpError(409, 'already_reviewed');
    event(t.id, 'system', staff.name, 'Ошибка проверена', 'ok', { event: b.event });
    return detail(staff, t);
  }
  if (t.role === 'staff' && b.op === 'ticket') {
    check(t.address.startsWith(staff.email + '/'));
    const e = sql
      .prepare("SELECT * FROM bot_events WHERE id=? AND thread=? AND author='ai'")
      .get(b.event, t.id);
    if (!e) throw new HttpError(404, 'missing_draft');
    const meta = JSON.parse(e.meta);
    if (meta.ticket) return { ticket: meta.ticket };
    if (!['bug', 'idea'].includes(meta.kind)) throw new HttpError(400, 'missing_draft');
    sql.exec('BEGIN IMMEDIATE');
    try {
      const ticket = createTicketFromBody(
        staff,
        { kind: meta.kind, text: nonempty(b.text), tab: meta.tab, category: 'other', device: b.device },
        'Помощник портала',
      );
      if (meta.file)
        sql.prepare('INSERT OR IGNORE INTO bot_ticket_files VALUES(?,?)').run(ticket.id, meta.file);
      sql
        .prepare('UPDATE bot_events SET meta=? WHERE id=?')
        .run(JSON.stringify({ ...meta, ticket: ticket.id }), e.id);
      event(t.id, 'system', 'Тикет', 'Создан тикет №' + ticket.id, 'ok', { ticket: ticket.id });
      sql.exec('COMMIT');
      return { ticket: ticket.id };
    } catch (err) {
      sql.exec('ROLLBACK');
      throw err;
    }
  }
  check(t.role === 'client' && operator(staff));
  const isAdmin = supervisor(staff);
  const list = linked(t);
  const request = b.request ? list.find((r) => r.id === Number(b.request)) : list.find((r) => !r.archived_at);
  if (b.request && !request) throw new HttpError(409, 'wrong_request');
  const name = staff.name && !staff.name.includes('@') ? staff.name.trim().split(/\s+/)[0] : 'Менеджер';
  if (b.op === 'take' || b.op === 'assign') {
    if (t.manager && t.manager !== 'external' && t.manager !== staff.email && !isAdmin)
      throw new HttpError(409, 'already_taken');
    let target = { email: staff.email, name };
    if (b.op === 'assign') {
      check(isAdmin);
      target = managers().find((s) => s.email === b.to);
      if (!target) throw new HttpError(400, 'unknown_manager');
    }
    sql
      .prepare('UPDATE bot_threads SET manager=?,manager_name=?,epoch=epoch+1 WHERE id=?')
      .run(target.email, target.name, t.id);
    sql.prepare("UPDATE bot_actions SET owner=? WHERE thread=? AND status='open'").run(target.email, t.id);
    if (request) {
      if (!db.takeRequest(request.id, target.email, target.name) && b.op === 'assign')
        sql
          .prepare("UPDATE requests SET taken_by_name=?,taken_by_id=? WHERE id=? AND status='taken'")
          .run(target.name, target.email, request.id);
    }
    event(t.id, 'system', name, 'Разговор взял(а) ' + target.name);
  } else {
    check(
      t.manager === staff.email ||
        (isAdmin && ['note', 'resolve', 'schedule', 'finish', 'reschedule'].includes(b.op)),
      'take_chat_first',
    );
    if (b.op === 'return') {
      sql
        .prepare(
          "UPDATE bot_actions SET status='missed' WHERE thread=? AND status='open' AND reminder!='' AND due<=?",
        )
        .run(t.id, Date.now());
      sql.prepare('UPDATE bot_threads SET manager=NULL,manager_name=NULL,epoch=epoch+1 WHERE id=?').run(t.id);
      event(t.id, 'system', name, 'Разговор возвращён боту');
    } else if (b.op === 'send') {
      const body = (name === 'Менеджер' ? name : name + ', менеджер') + '\n' + nonempty(b.text);
      await deliver(t, 'manager', name, body, () => sendClient(t, body));
      suggestFollowup(t, body, staff).catch(() =>
        event(t.id, 'system', 'Контроль срока', 'Предложение действия недоступно'),
      );
    } else if (b.op === 'visit' || b.op === 'cancelVisit') {
      if (!request || request.archived_at) throw new HttpError(400, 'active_request_required');
      const old = sql.prepare('SELECT * FROM bot_visits WHERE request=?').get(request.id);
      const at = Number(b.due);
      if (
        b.op === 'visit' &&
        (!Number.isSafeInteger(at) || at <= Date.now() || !['delivery', 'office'].includes(b.kind))
      )
        throw new HttpError(400, 'bad_deadline');
      const place = b.op === 'visit' ? nonempty(b.place) : '';
      sql.exec('BEGIN IMMEDIATE');
      try {
        if (old?.action)
          sql
            .prepare("UPDATE bot_actions SET status='cancelled' WHERE id=? AND status='open'")
            .run(old.action);
        if (b.op === 'cancelVisit') sql.prepare('DELETE FROM bot_visits WHERE request=?').run(request.id);
        else {
          const due = at - settings().visitLead * 60000;
          const reminder = String(b.reminder || '')
            .trim()
            .slice(0, 3500);
          const action =
            reminder && due > Date.now()
              ? Number(
                  sql
                    .prepare(
                      'INSERT INTO bot_actions(thread,request,title,due,owner,reminder) VALUES(?,?,?,?,?,?)',
                    )
                    .run(t.id, request.id, 'Напоминание о встрече', due, staff.email, reminder)
                    .lastInsertRowid,
                )
              : null;
          sql
            .prepare('INSERT OR REPLACE INTO bot_visits VALUES(?,?,?,?,?,?)')
            .run(request.id, t.id, at, place, b.kind, action);
        }
        event(
          t.id,
          'system',
          name,
          b.op === 'visit' ? 'Время и место подтверждены' : 'Встреча отменена',
          'ok',
          { at: b.due, place, request: request.id },
        );
        sql.exec('COMMIT');
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    } else if (b.op === 'note') event(t.id, 'note', name, nonempty(b.text));
    else if (['schedule', 'reschedule', 'finish'].includes(b.op)) {
      const due = Number(b.due);
      if (b.op !== 'finish' && (!Number.isSafeInteger(due) || due <= Date.now()))
        throw new HttpError(400, 'bad_deadline');
      const title = nonempty(b.text);
      if (b.op === 'schedule')
        sql
          .prepare('INSERT INTO bot_actions(thread,request,title,due,owner,reminder) VALUES(?,?,?,?,?,?)')
          .run(
            t.id,
            request?.id || null,
            title,
            due,
            t.manager || staff.email,
            b.reminder ? nonempty(b.reminder) : '',
          );
      else {
        const r = sql
          .prepare(
            "UPDATE bot_actions SET status=?,due=coalesce(?,due) WHERE id=? AND thread=? AND status='open'",
          )
          .run(b.op === 'finish' ? 'done' : 'open', b.op === 'finish' ? null : due, b.action, t.id);
        if (!r.changes) throw new HttpError(409, 'action_closed');
      }
      event(t.id, 'system', name, title, 'ok', { operation: b.op, due: b.due || null });
    } else throw new HttpError(400, 'unknown_action');
  }
  return detail(staff, getThread(t.id));
}

export async function botPortal(staff, req, res, url) {
  const path = url.pathname.split('/').pop(),
    q = url.searchParams;
  const b = req.method === 'POST' ? await readJson(req, path === 'helper' ? 17 * 1024 * 1024 : 20000) : {};
  let out;
  if (path === 'helper') out = await help(staff, b);
  else if (path === 'act') out = await act(staff, b);
  else if (path === 'thread') {
    if (q.has('request')) check(operator(staff));
    const t = q.has('request') ? requestThread(Number(q.get('request'))) : getThread(Number(q.get('id')));
    out = detail(staff, t, q.get('before'));
  } else if (path === 'report-image') {
    check(supervisor(staff) || can(staff, 'finance.view'));
    const r = sql.prepare('SELECT * FROM bot_fin_sources WHERE seq=?').get(Number(q.get('id')));
    if (!r?.image) throw new HttpError(404, 'image_unavailable');
    const t = thread('finance', 'observer', r.gid + '/' + (r.day || r.ts.slice(0, 10)), r.day || 'Отчёт');
    event(t.id, 'system', staff.email, 'Открыт оригинал отчёта', 'ok', { source: r.seq });
    res.writeHead(200, {
      'Content-Type': r.mime,
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'attachment',
      'Cache-Control': 'no-store',
    });
    return res.end(Buffer.from(r.image));
  } else if (path === 'file') {
    const f = getFile(q.get('id'));
    if (!f) throw new HttpError(404, 'file_not_found');
    if (!(can(staff, 'tickets.edit') && sql.prepare('SELECT 1 FROM bot_ticket_files WHERE file=?').get(f.id)))
      accessible(staff, getThread(f.thread));
    const data = await fs.readFile(filePath(f.id));
    event(f.thread, 'system', staff.email, 'Открыт файл', 'ok', { file: f.id });
    res.writeHead(200, {
      'Content-Type': f.mime,
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'attachment',
      'Cache-Control': 'no-store',
    });
    return res.end(data);
  } else if (path === 'conversations') {
    check(operator(staff));
    out = sql
      .prepare("SELECT * FROM bot_threads WHERE role='client' AND id<? ORDER BY id DESC LIMIT 100")
      .all(number(q.get('before'), Number.MAX_SAFE_INTEGER));
  } else if (path === 'inbox') {
    check(operator(staff));
    const rows = issues().filter(
      (i) => supervisor(staff) || i.owner === staff.email || (i.request && !i.owner),
    );
    out = { issues: rows };
  } else if (path === 'reconciliation') {
    check(supervisor(staff) || can(staff, 'finance.view'));
    const month = q.get('month') || new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 7);
    out = {
      reports: dailyReports(month),
      summary: monthComparison(month),
    };
  } else {
    check(supervisor(staff));
    if (path === 'groups') {
      const result = await observerCall('GET', '/status');
      out = {
        groups: (result.groups || [])
          .filter((g) => g.id !== result.groupId)
          .map(({ id, subject }) => ({ id, subject })),
        work: result.groupId,
      };
    } else if (path === 'settings') {
      validateSettings(b);
      if (b.financeGroup && [wabotStatus().groupId, wabotSettings().eventsGroup].includes(b.financeGroup))
        throw new HttpError(400, 'groups_must_differ');
      if (Object.hasOwn(b, 'financeGroup') && settings().financeGroup !== b.financeGroup)
        await observerCall('POST', '/config', { financeGroup: b.financeGroup });
      out = saveSettings(b, staff.email);
    } else if (path === 'preview') {
      const { result } = await askRental(
        {
          conversation: [{ who: 'client', text: nonempty(b.text) }],
          offers: [],
          today: new Date().toISOString().slice(0, 10),
        },
        String(b.tone || '').slice(0, 4000),
      );
      out = { reply: result.reply };
    } else if (path === 'threads') {
      const term = '%' + String(q.get('q') || '').slice(0, 120) + '%',
        before = number(q.get('before'), Number.MAX_SAFE_INTEGER),
        role = q.get('role') || '';
      const from = Date.parse(q.get('from') + 'T00:00:00+07:00') || 0;
      const until =
        (Date.parse(q.get('to') + 'T00:00:00+07:00') || Number.MAX_SAFE_INTEGER - 86400000) + 86400000;
      const channel = q.get('channel') || '',
        mode = q.get('mode') || '';
      out = sql
        .prepare(
          `SELECT t.* FROM bot_threads t WHERE t.id<? AND (?='' OR role=?) AND updated>=? AND updated<? AND (?='' OR channel=?) AND (?='' OR (?='manual' AND manager IS NOT NULL) OR (?='auto' AND manager IS NULL)) AND
        (name LIKE ? OR address LIKE ? OR EXISTS(SELECT 1 FROM bot_events e WHERE e.thread=t.id AND body LIKE ?) OR EXISTS(SELECT 1 FROM requests r WHERE r.client_chat_id=t.address AND r.channel=CASE t.channel WHEN 'wabot' THEN 'whatsapp' ELSE t.channel END AND r.id=?))
        ORDER BY t.id DESC LIMIT 100`,
        )
        .all(
          before,
          role,
          role,
          from,
          until,
          channel,
          channel,
          mode,
          mode,
          mode,
          term,
          term,
          term,
          Number((q.get('q') || '').replace(/^#/, '')) || 0,
        );
    } else if (path === 'journal') {
      out = sql
        .prepare(
          `SELECT e.*,t.role,t.channel FROM bot_events e JOIN bot_threads t ON t.id=e.thread WHERE e.id<? AND (?='' OR json_extract(meta,'$.file') IS NOT NULL) ORDER BY e.id DESC LIMIT 100`,
        )
        .all(number(q.get('before'), Number.MAX_SAFE_INTEGER), q.get('files') || '');
    } else if (path === 'overview') {
      out = {
        settings: settings(),
        issues: issues(),
        managers: managers(),
        counts: sql
          .prepare(
            "SELECT t.role,count(DISTINCT t.id) chats,count(*) messages FROM bot_events e JOIN bot_threads t ON t.id=e.thread WHERE date(e.ts/1000,'unixepoch','+7 hours')=date('now','+7 hours') GROUP BY t.role",
          )
          .all(),
        versions: sql.prepare('SELECT id,ts,editor FROM bot_versions ORDER BY id DESC LIMIT 10').all(),
        usage: sql
          .prepare(
            "SELECT purpose,count(*) AS n,round(sum(usd),4) AS usd FROM ai_usage WHERE purpose IN ('rental_chat','portal_helper','finance_reconciliation') AND at>=strftime('%Y-%m-%dT%H:%M:%SZ','now','+7 hours','start of month','-7 hours') GROUP BY purpose",
          )
          .all(),
        observer: observerStatus(),
        wa: wabotStatus(),
        kapso: whatsappStatus(),
        telegram: telegramBotUsername(),
        ai: Boolean(process.env.ANTHROPIC_API_KEY),
      };
    } else throw new HttpError(404, 'unknown_route');
  }
  return sendJson(res, 200, out);
}
