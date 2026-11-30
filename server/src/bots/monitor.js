import { purgeAttachments } from './helper.js';
import { financeIssues } from './finance.js';
import { raw, listActiveRequests, setPostError } from '../db.js';
import { workingMinutes } from '../dashboard.js';
import { activeStaff } from '../access.js';
import { config } from '../config.js';
import { mailEnabled, sendMail } from '../mail.js';
import { telegramEnabled, sendMessage } from '../telegram/api.js';
import { sendText } from '../whatsapp/api.js';
import { wabotSend, waGroupChosen, postRequestToWaGroup } from '../wabot.js';
import { escapeHtml } from '../format.js';
import { settings, event, deliver, getThread } from './store.js';

export function sendClient(t, body, automatic = false) {
  if (t.channel === 'telegram') return sendMessage(t.address, escapeHtml(body));
  if (t.channel === 'wabot')
    return wabotSend(t.address, body, null, null, automatic ? { id: t.id, epoch: t.epoch } : null);
  if (t.channel === 'whatsapp') return sendText(t.address, body);
  throw new Error('unsupported_channel');
}

export function issues(now = Date.now()) {
  const cfg = settings(),
    result = [];
  const push = (key, title, late, extra) => result.push({ key, title, late, ...extra });
  for (const r of listActiveRequests()) {
    const ts = Date.parse(r.created_at),
      urgent = r.kind === 'roadside';
    const minutes = urgent ? (now - ts) / 60000 : workingMinutes(ts, now, cfg.workStart, cfg.workEnd);
    const link = {
      request: r.id,
      conversation: ['whatsapp', 'telegram'].includes(r.channel) && Boolean(r.client_chat_id),
    };
    if (r.status === 'new' && (urgent || minutes >= cfg.newWarn))
      push(
        'request:' + r.id,
        urgent ? 'Срочная помощь на дороге' : 'Заявка без ответственного',
        urgent ? minutes >= cfg.urgent : minutes >= cfg.newLate,
        link,
      );
    if (r.wa_post_error || r.tg_post_error)
      push('group:' + r.id, 'Ошибка отправки в рабочую группу', true, link);
  }
  for (const t of raw
    .prepare('SELECT * FROM bot_threads WHERE manager IS NOT NULL AND waiting_since IS NOT NULL')
    .all()) {
    const age = workingMinutes(t.waiting_since, now, cfg.workStart, cfg.workEnd);
    if (age >= cfg.replyWarn)
      push('reply:' + t.id + ':' + t.waiting_since, 'Клиент ждёт ответа', age >= cfg.replyLate, {
        thread: t.id,
        owner: t.manager,
      });
  }
  for (const a of raw
    .prepare("SELECT * FROM bot_actions WHERE status='open' AND due<=?")
    .all(now + cfg.actionWarn * 60000)) {
    push(
      'action:' + a.id + ':' + a.due,
      (a.due <= now ? 'Просрочено: ' : 'Приближается срок: ') + a.title,
      now - a.due >= cfg.actionLate * 60000,
      { thread: a.thread, request: a.request, owner: a.owner },
    );
  }
  for (const e of raw
    .prepare(
      "SELECT id,thread,label FROM bot_events WHERE status IN ('failed','uncertain') AND author!='finance' ORDER BY id DESC",
    )
    .all())
    push('error:' + e.id, 'Ошибка: ' + e.label, true, { thread: e.thread });
  return result.concat(financeIssues(now));
}

export function recipients(issue, cfg, staff) {
  const selected = new Map();
  const add = (s) => {
    const key = s.email || s.telegramId;
    if (key) selected.set(key, s);
  };
  if (issue.owner) staff.filter((s) => s.email === issue.owner).forEach(add);
  if (issue.late) {
    staff.filter((s) => s.roleId === 'admin' || (cfg.notifyOwner && s.roleId === 'owner')).forEach(add);
    for (const email of config.staff.extraEmails) if (!selected.has(email)) add({ email });
  } else if (!issue.owner) staff.filter((s) => s.roleId === 'manager').forEach(add);
  return selected;
}

async function notify(openIssues, cfg, staff) {
  const batches = new Map();
  const known = raw.prepare('SELECT 1 FROM bot_notified WHERE issue=? AND recipient=?');
  for (const issue of openIssues) {
    const code = issue.key + (issue.late ? ':late' : ':warn');
    for (const [key, person] of recipients(issue, cfg, staff)) {
      if (known.get(code, key)) continue;
      if (!batches.has(key)) batches.set(key, { person, entries: [] });
      batches.get(key).entries.push({ code, issue });
    }
  }
  for (const [key, { person, entries }] of batches) {
    const tab =
      ['admin', 'owner'].includes(person.roleId) || config.staff.extraEmails.includes(key)
        ? 'bots'
        : 'requests';
    const lines = entries.slice(0, 6).map(({ issue }) => {
      const target = issue.thread
        ? 'thread=' + issue.thread
        : issue.request
          ? (issue.conversation === false ? 'card=' : 'request=') + issue.request
          : '';
      return (
        (issue.request ? '№' + issue.request + ' · ' : '') +
        issue.title.slice(0, 150) +
        '\n' +
        config.staff.url +
        '/?' +
        target +
        '#' +
        tab
      );
    });
    if (entries.length > 6) lines.push('Всего требуют внимания: ' + entries.length);
    const text = lines.join('\n\n');
    try {
      let delivered = false;
      if (telegramEnabled && person.telegramId) {
        try {
          await sendMessage(person.telegramId, escapeHtml(text));
          delivered = true;
        } catch (err) {
          if (!mailEnabled || !person.email) throw err;
        }
      }
      if (!delivered) {
        if (!mailEnabled || !person.email) continue;
        await sendMail({
          to: person.email,
          subject: 'JetMobility · Требует внимания',
          text,
          html: escapeHtml(text),
        });
      }
      for (const { code } of entries)
        raw.prepare('INSERT OR IGNORE INTO bot_notified VALUES(?,?,?)').run(code, key, Date.now());
    } catch (err) {
      console.warn('Bot alert delivery failed', err.code || 'transport');
    }
  }
}

async function reminders(now) {
  const rows = raw
    .prepare(
      "SELECT * FROM bot_actions WHERE status='open' AND reminder!='' AND due<=? ORDER BY due LIMIT 100",
    )
    .all(now);
  for (const a of rows) {
    if (
      a.request &&
      !raw.prepare('SELECT 1 FROM requests WHERE id=? AND archived_at IS NULL').get(a.request)
    ) {
      raw.prepare("UPDATE bot_actions SET status='cancelled' WHERE id=?").run(a.id);
      continue;
    }
    const t = getThread(a.thread);
    if (!t || t.manager) continue;
    if (now - a.due > 10 * 60000) {
      raw.prepare("UPDATE bot_actions SET status='missed' WHERE id=?").run(a.id);
      event(t.id, 'system', 'Напоминание пропущено', a.title, 'failed');
      continue;
    }
    raw.prepare("UPDATE bot_actions SET status='sending' WHERE id=?").run(a.id);
    try {
      const sent = await deliver(t, 'ai', 'Напоминание', a.reminder, () => sendClient(t, a.reminder, true));
      raw.prepare('UPDATE bot_actions SET status=? WHERE id=?').run(sent ? 'done' : 'missed', a.id);
    } catch {
      raw.prepare("UPDATE bot_actions SET status='failed' WHERE id=?").run(a.id);
    }
  }
}

export function startBotMonitor() {
  raw.prepare("UPDATE bot_events SET status='uncertain' WHERE status='sending'").run();
  raw.prepare("UPDATE bot_actions SET status='failed' WHERE status='sending'").run();
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await purgeAttachments();
      await reminders(Date.now());
      const cfg = settings();
      if (!cfg.monitor) return;
      const staff = activeStaff();
      await notify(issues(), cfg, staff);
      if (waGroupChosen())
        for (const r of raw
          .prepare(
            'SELECT * FROM requests WHERE wa_post_error IS NOT NULL AND wa_group_message_id IS NULL AND archived_at IS NULL ORDER BY id DESC LIMIT 10',
          )
          .all()) {
          const key = 'retry:' + r.id;
          if (
            raw.prepare('SELECT 1 FROM bot_notified WHERE issue=? AND ts>?').get(key, Date.now() - 10 * 60000)
          )
            continue;
          raw.prepare('INSERT OR REPLACE INTO bot_notified VALUES(?,?,?)').run(key, 'wa', Date.now());
          if (await postRequestToWaGroup(r)) setPostError(r.id, 'wa', null);
        }
    } catch (err) {
      console.error('Bot monitor:', err.message);
    } finally {
      running = false;
    }
  };
  setInterval(tick, 60000).unref();
}
