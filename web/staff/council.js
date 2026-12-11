/*
 * «🏛 Совет ИИ-агентов» — раздел вкладки «🪪 Персонал» (только владелец и админ).
 * Шесть ИИ-агентов отделов: у каждого цифры и проблемы за сегодня / 7 / 30 дней (правила, без ИИ),
 * чат (вопрос агенту — ответ по данным портала, агент только смотрит), «❓ Спросить всех» — один
 * вопрос сразу шести. Под ответом «＋ Задача»: человек ставит её от своего имени (без пометки ИИ):
 * Механику — заявка в «🔧 Сервис», остальным — внутренняя заявка сотруднику.
 * Подключается из team.js: window.STAFF_COUNCIL.create(ctx). Тексты — i18n (cn.*).
 */
(function () {
  'use strict';

  const PERIODS = ['today', 'yesterday', '7d', '30d'];
  const QUICK = ['important', 'problems', 'suggest'];
  const PRIORITIES = ['normal', 'high', 'urgent'];
  const PERIOD_KEY = 'jr_council_period';

  function create(ctx) {
    const { api, t, esc } = ctx;
    const saved = (() => { try { return localStorage.getItem(PERIOD_KEY); } catch { return null; } })();
    const st = {
      period: PERIODS.includes(saved) ? saved : 'today',
      data: null, key: null, loading: false, failed: false,
      // открытый разговор: { dept, data, loading, failed, sending, error, draft }
      chat: null,
      // «Спросить всех»: текст, идёт ли запрос, ответы { batch, question, answers }
      all: { text: '', sending: false, result: null, error: null },
      // форма «＋ Задача» под ответом: { dept, msgId, title, details, assignee, due, priority, busy, error }
      task: null,
      // «Задача В-12 поставлена» — под формой, пока не закрыли разговор
      done: null
    };

    /* ------------------------------------------------------------ Данные */

    // Перерисовать и вернуть курсор в поле ввода, если человек печатал
    function redraw() {
      const a = document.activeElement;
      const keep = a?.matches?.('[data-cn-input]') ? { name: a.dataset.cnInput, pos: a.selectionStart } : null;
      ctx.rerender();
      if (!keep) return;
      const el = document.querySelector(`[data-cn-input="${keep.name}"]`);
      if (!el) return;
      el.focus();
      try { el.setSelectionRange(keep.pos, keep.pos); } catch { /* поле без курсора */ }
    }

    async function load(force = false) {
      const key = st.period;
      if (!force && (st.key === key || st.loading)) return;
      if (st.key !== key) st.data = null;
      st.key = key;
      st.loading = true;
      redraw();
      try {
        const data = await api(`/team/council?period=${encodeURIComponent(key)}`);
        if (st.key === key) { st.data = data; st.failed = false; }
      } catch {
        if (st.key === key) st.failed = true;
      }
      st.loading = false;
      redraw();
    }

    async function openChat(dept, { taskBatch = null } = {}) {
      if (st.chat?.dept !== dept) {
        st.chat = { dept, data: null, loading: true, failed: false, sending: false, error: null, draft: '' };
        st.task = null;
        st.done = null;
      }
      redraw();
      requestAnimationFrame(() => document.querySelector('[data-cn-chat]')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
      try {
        const data = await api(`/team/council/chat?agent=${encodeURIComponent(dept)}`);
        if (st.chat?.dept !== dept) return;
        st.chat.data = data;
        st.chat.failed = false;
        if (taskBatch) {
          const msg = [...data.messages].reverse().find((m) => m.role === 'assistant' && m.batch === taskBatch);
          if (msg) startTask(msg);
        }
      } catch {
        if (st.chat?.dept === dept) st.chat.failed = true;
      }
      if (st.chat?.dept === dept) st.chat.loading = false;
      redraw();
      if (taskBatch) requestAnimationFrame(() => document.querySelector('[data-cn-taskform]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    }

    const errText = (err) => {
      const code = err?.code || 'failed';
      for (const key of [`cn.err.${code}`, `tm.reason.${code}`]) if (t(key) !== key) return t(key);
      return t('cn.err.failed');
    };

    async function send(text) {
      const chat = st.chat;
      const clean = String(text || '').trim();
      if (!chat || chat.sending || !clean) return;
      chat.sending = true;
      chat.error = null;
      chat.pending = clean;
      chat.draft = '';
      st.done = null;
      redraw();
      requestAnimationFrame(() => document.querySelector('.cn-thinking')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
      try {
        const data = await api('/team/council/ask', { body: { agent: chat.dept, text: clean, period: st.period } });
        if (st.chat === chat) chat.data = data;
      } catch (err) {
        if (st.chat === chat) { chat.error = errText(err); chat.draft = clean; }
      }
      chat.sending = false;
      chat.pending = null;
      redraw();
      requestAnimationFrame(() => {
        const list = document.querySelectorAll('.cn-chat .cn-msg--ai');
        list[list.length - 1]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
      if (!chat.error) markAnswered([chat.dept]);
    }

    // Время последнего ответа на карточке агента — без пересчёта цифр
    function markAnswered(depts) {
      const at = new Date().toISOString();
      for (const a of st.data?.agents || []) if (depts.includes(a.dept)) a.lastAt = at;
      redraw();
    }

    async function askAll() {
      const text = st.all.text.trim();
      if (!text || st.all.sending) return;
      st.all.sending = true;
      st.all.error = null;
      st.all.result = null;
      redraw();
      try {
        const r = await api('/team/council/ask-all', { body: { text, period: st.period } });
        st.all.result = { batch: r.batch, question: text, answers: r.answers };
        st.all.text = '';
      } catch (err) {
        st.all.error = errText(err);
      }
      st.all.sending = false;
      redraw();
      // История разговоров изменилась: обновим открытый разговор и время ответов на карточках
      if (st.chat) openChat(st.chat.dept);
      if (st.all.result) markAnswered(st.all.result.answers.filter((x) => x.reply).map((x) => x.agent));
    }

    async function clearChat() {
      const chat = st.chat;
      if (!chat || chat.sending) return;
      if (!window.confirm(t('cn.clearAsk', { name: agentName(chat.dept) }))) return;
      try {
        await api('/team/council/clear', { body: { agent: chat.dept } });
        if (st.chat === chat && chat.data) chat.data.messages = [];
        st.task = null;
        st.done = null;
      } catch (err) {
        chat.error = errText(err);
      }
      redraw();
    }

    /* ------------------------------------------------------------ Задача */

    // Заголовок — первая содержательная строка ответа (без «• » и «1.»), подробности — весь ответ
    function startTask(msg) {
      const lines = String(msg.text || '').split('\n').map((s) => s.replace(/^[\s•*\-–—\d.)]+/, '').trim()).filter((s) => s.length >= 3);
      const title = (lines[0] || '').slice(0, 120);
      const targets = st.chat?.data?.targets?.people || [];
      const named = targets.find((p) => p.name && p.name.length >= 3 && msg.text.includes(p.name));
      st.task = { dept: st.chat.dept, msgId: msg.id, title, details: msg.text, assignee: named ? named.email : '', due: '', priority: 'normal', busy: false, error: null };
      st.done = null;
    }

    async function submitTask(form) {
      const task = st.task;
      if (!task || task.busy) return;
      const f = new FormData(form);
      Object.assign(task, { title: String(f.get('title') || '').trim(), details: String(f.get('details') || ''), assignee: String(f.get('assigneeEmail') || ''), due: String(f.get('due') || ''), priority: String(f.get('priority') || 'normal') });
      if (task.title.length < 3) { task.error = t('rt.titleRequired'); redraw(); return; }
      task.busy = true;
      task.error = null;
      redraw();
      try {
        const r = await api('/team/council/task', { body: { dept: task.dept, title: task.title, details: task.details, assigneeEmail: task.assignee, due: task.due, priority: task.priority } });
        st.task = null;
        st.done = { dept: task.dept, msgId: task.msgId, text: t(r.kind === 'service' ? 'cn.taskDoneService' : 'cn.taskDone', { no: r.number, who: r.assignee || t(r.kind === 'service' ? 'cn.toAnyMech' : 'cn.toNobody') }) };
      } catch (err) {
        task.busy = false;
        task.error = errText(err);
      }
      redraw();
    }

    /* ------------------------------------------------------------ Помощники */

    const head = (dept) => ctx.agentOf(dept);
    const agentName = (dept) => { const x = head(dept); return x ? ctx.nameOf(x) : dept; };
    const num = (n, digits = 0) => Number(n || 0).toLocaleString(ctx.locale?.() || 'ru-RU', { maximumFractionDigits: digits });
    const time = (iso) => {
      if (!iso) return '';
      const d = new Date(iso);
      const today = new Date().toDateString() === d.toDateString();
      return d.toLocaleString(ctx.locale?.() || 'ru-RU', today ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    };
    const reasonOf = (code) => (t(`tm.reason.${code}`) !== `tm.reason.${code}` ? t(`tm.reason.${code}`) : t('tm.reason.other'));

    // Значение цифры по формату с сервера: n, thb, min, pct, usd, h, text
    function value(x) {
      if (x.v === null || x.v === undefined || x.v === '') return '—';
      switch (x.f) {
        case 'thb': return `${num(x.v)} ฿`;
        case 'min': return t('cn.f.min', { n: num(x.v) });
        case 'pct': return `${num(x.v)} %`;
        case 'usd': return Number(x.v) > 0 && Number(x.v) < 0.005 ? '< $0.01' : `$${Number(x.v).toFixed(2)}`;
        case 'h': return t('cn.f.h', { n: num(x.v, 1) });
        case 'text': return String(x.v);
        default: return num(x.v);
      }
    }

    function sub(x) {
      if (x.k === 'bookings' && x.thb) return `${num(x.thb)} ฿`;
      if (x.k === 'tomorrow') return t('cn.f.tomorrow', { p: num(x.pickups), r: num(x.returns) });
      return '';
    }

    // Текст проблемы: подставляем названия (причина, ИИ-сотрудники, номера заявок)
    function problemText(p) {
      const v = { ...p.p };
      if (v.cause) v.cause = t(`dg.c.${v.cause}`);
      if (v.reason) v.reason = t(`rq.lost.${v.reason}`);
      if (Array.isArray(v.ids)) v.ids = p.k === 'aiBudget' ? v.ids.map((id) => t(`tm.ai.${id}`)).join(', ') : v.ids.map((id) => `#${id}`).join(', ');
      if (Array.isArray(v.cars)) v.cars = v.cars.join(', ');
      if (Array.isArray(v.names)) v.names = v.names.join(', ');
      if (v.thb !== undefined) v.thb = num(Math.abs(v.thb));
      if (v.h !== undefined) v.h = num(v.h, 1);
      return t(`cn.p.${p.k}`, v);
    }

    /* ------------------------------------------------------------ Экран */

    function render() {
      const periods = PERIODS.map((p) => `<button type="button" class="chip" data-cn-period="${p}" aria-pressed="${st.period === p}">${esc(t(`cn.per.${p}`))}</button>`).join('');
      const range = st.data && st.data.from ? (st.data.from === st.data.to ? st.data.from : `${st.data.from} – ${st.data.to}`) : '';
      const top = `<section class="card cn-head">
          <h3>🏛 ${esc(t('cn.title'))}</h3>
          <p class="muted jr-small">${esc(t('cn.lead'))}</p>
          <div class="chips">${periods}${range ? `<span class="muted jr-small">${esc(range)}</span>` : ''}</div>
          ${renderAskAll()}
        </section>`;
      let grid;
      if (st.failed) grid = `<p class="error">${esc(t('app.loadFailed'))}</p>`;
      else if (!st.data) grid = `<p class="muted">${esc(t('app.loading'))}</p>`;
      else grid = `<div class="cn-grid">${st.data.agents.map(renderAgent).join('')}</div>`;
      return `<div class="cn">${top}${renderChat()}${grid}<p class="muted jr-small tm-note">${esc(t('cn.note'))}</p></div>`;
    }

    function renderAskAll() {
      const a = st.all;
      let result = '';
      if (a.sending) result = `<p class="cn-thinking">⏳ ${esc(t('cn.thinkingAll'))}</p>`;
      else if (a.error) result = `<p class="error" role="status">${esc(a.error)}</p>`;
      else if (a.result) {
        const rows = a.result.answers.map((x) => {
          const agent = head(x.agent);
          const body = x.reply ? `<p class="cn-text">${esc(x.reply)}</p>` : `<p class="muted jr-small">⚠️ ${esc(errText({ code: x.error }))}</p>`;
          return `<li class="cn-answer tm-dept--${esc(x.agent)}">
              <div class="cn-answer__who">${agent ? ctx.face(agent) : ''}<b>${esc(agentName(x.agent))}</b></div>
              ${body}
              <div class="cn-btns">
                <button type="button" class="btn btn--small" data-cn-ask="${esc(x.agent)}">💬 ${esc(t('cn.continue'))}</button>
                ${x.reply ? `<button type="button" class="btn btn--small" data-cn-alltask="${esc(x.agent)}">＋ ${esc(t('cn.task'))}</button>` : ''}
              </div>
            </li>`;
        }).join('');
        result = `<div class="cn-answers">
            <div class="mk-label">${esc(t('cn.allAnswers'))}</div>
            <p class="cn-question">❓ ${esc(a.result.question)}</p>
            <ul class="cn-alist">${rows}</ul>
            <button type="button" class="btn btn--small" data-cn-allclose>${esc(t('cn.hide'))}</button>
          </div>`;
      }
      return `<form class="mk-form cn-all" data-cn-all data-nodraft>
          <label class="field"><span>❓ ${esc(t('cn.askAll'))}</span>
            <textarea class="search" name="text" rows="2" maxlength="3000" data-cn-input="all" placeholder="${esc(t('cn.askAllPh'))}"${a.sending ? ' disabled' : ''}>${esc(a.text)}</textarea></label>
          <div class="cn-btns"><button type="submit" class="btn btn--primary"${a.sending ? ' disabled' : ''}>❓ ${esc(t('cn.askAllBtn'))}</button>
            <span class="muted jr-small">${esc(t('cn.askAllHint'))}</span></div>
        </form>${result}`;
    }

    function renderAgent(x) {
      const agent = head(x.dept);
      const nums = x.nums.map((c) => {
        const val = value(c);
        const s = sub(c);
        return `<div class="tm-mcell${val === '—' || c.v === 0 ? ' is-dim' : ''}"><dt>${esc(t(`cn.n.${c.k}`))}</dt><dd>${esc(val)}${s ? `<small>${esc(s)}</small>` : ''}</dd></div>`;
      }).join('');
      let problems;
      if (!x.ok) problems = `<p class="error jr-small">${esc(t('cn.boardFailed'))}</p>`;
      else if (x.problems.length) problems = `<ul class="cn-problems">${x.problems.map((p) => `<li class="is-${esc(p.tone)}">${p.tone === 'bad' ? '🔴' : '🟠'} ${esc(problemText(p))}</li>`).join('')}</ul>`;
      else problems = `<p class="cn-ok">✓ ${esc(t('cn.noProblems'))}</p>`;
      let state = '';
      if (!x.on) state = `<p class="muted jr-small">⏸️ ${esc(t('cn.off'))}</p>`;
      else if (!x.ready) state = `<p class="error jr-small">⚠️ ${esc(reasonOf(x.reason))}</p>`;
      const open = st.chat?.dept === x.dept;
      return `<section class="card cn-agent tm-dept--${esc(x.dept)}${open ? ' is-open' : ''}">
          <div class="cn-agent__top">${agent ? ctx.face(agent) : ''}<div><h3>${esc(agentName(x.dept))}</h3><div class="muted jr-small">${ctx.deptIcon(x.dept)} ${esc(ctx.deptName(x.dept))}</div></div>${ctx.modelBadge(x.model, true)}</div>
          <dl class="tm-mgrid cn-nums">${nums}</dl>
          ${ctx.goals ? ctx.goals(x.goals) : ''}
          ${problems}
          ${state}
          <div class="cn-btns">
            <button type="button" class="btn btn--small${open ? '' : ' btn--primary'}" data-cn-ask="${esc(x.dept)}"${x.on ? '' : ' disabled'}>💬 ${esc(t(open ? 'cn.opened' : 'cn.ask'))}</button>
            ${x.lastAt ? `<span class="muted jr-small">${esc(t('cn.lastAt', { at: time(x.lastAt) }))}</span>` : ''}
          </div>
        </section>`;
    }

    function renderChat() {
      const c = st.chat;
      if (!c) return '';
      const agent = head(c.dept);
      const d = c.data;
      let body;
      if (c.failed) body = `<p class="error">${esc(t('app.loadFailed'))}</p>`;
      else if (!d) body = `<p class="muted">${esc(t('app.loading'))}</p>`;
      else {
        const msgs = d.messages.map(renderMsg).join('');
        const pending = c.pending ? `<div class="cn-msg cn-msg--me"><p class="cn-text">${esc(c.pending)}</p></div>` : '';
        body = `<div class="cn-msgs">${msgs || pending ? `${msgs}${pending}` : `<p class="muted cn-empty">${esc(t('cn.chatEmpty', { name: agentName(c.dept) }))}</p>`}
          ${c.sending ? `<p class="cn-thinking">⏳ ${esc(t('cn.thinking', { name: agentName(c.dept) }))}</p>` : ''}</div>`;
      }
      const state = d && !d.ready ? `<p class="error jr-small">⚠️ ${esc(d.on ? reasonOf(d.reason) : t('cn.off'))}</p>` : '';
      const off = Boolean(d && !d.ready);
      const quick = QUICK.map((q) => `<button type="button" class="chip" data-cn-quick="${q}"${c.sending || off ? ' disabled' : ''}>${esc(t(`cn.q.${q}`))}</button>`).join('');
      return `<section class="card cn-chat tm-dept--${esc(c.dept)}" data-cn-chat aria-label="${esc(agentName(c.dept))}">
          <div class="cn-chat__top">${agent ? ctx.face(agent) : ''}
            <div class="cn-chat__title"><h3>💬 ${esc(agentName(c.dept))}</h3><div class="muted jr-small">${ctx.deptIcon(c.dept)} ${esc(ctx.deptName(c.dept))} · ${esc(t(`cn.per.${st.period}`))}</div></div>
            ${d ? ctx.modelBadge(d.model, true) : ''}
            <button type="button" class="icon-btn icon-btn--plain" data-cn-close aria-label="${esc(t('tm.close'))}">×</button></div>
          ${body}
          ${c.error ? `<p class="error" role="status">${esc(c.error)}</p>` : ''}
          ${state}
          <div class="chips cn-quick">${quick}</div>
          <form class="cn-send" data-cn-send data-nodraft>
            <textarea class="search" name="text" rows="2" maxlength="3000" data-cn-input="chat" placeholder="${esc(t('cn.askPh', { name: agentName(c.dept) }))}"${c.sending || off ? ' disabled' : ''}>${esc(c.draft || '')}</textarea>
            <button type="submit" class="btn btn--primary"${c.sending || off ? ' disabled' : ''}>➤ ${esc(t('cn.send'))}</button>
          </form>
          <div class="cn-btns"><button type="button" class="btn btn--small" data-cn-clear${c.sending || !d?.messages?.length ? ' disabled' : ''}>↺ ${esc(t('cn.clear'))}</button>
            <span class="muted jr-small">${esc(t('cn.chatNote'))}</span></div>
        </section>`;
    }

    function renderMsg(m) {
      if (m.role === 'user') {
        return `<div class="cn-msg cn-msg--me"><p class="cn-text">${esc(m.text)}</p><small class="muted">${esc(time(m.at))}${m.batch ? ` · ❓ ${esc(t('cn.toAll'))}` : ''}</small></div>`;
      }
      const task = st.task && st.task.msgId === m.id ? renderTaskForm() : '';
      const done = st.done && st.done.msgId === m.id ? `<p class="md-status is-ok" role="status">✓ ${esc(st.done.text)}</p>` : '';
      return `<div class="cn-msg cn-msg--ai"><p class="cn-text">${esc(m.text)}</p>
          <div class="cn-msg__foot"><small class="muted">${esc(time(m.at))}</small>
            ${task ? '' : `<button type="button" class="btn btn--small" data-cn-task="${esc(String(m.id))}">＋ ${esc(t('cn.task'))}</button>`}</div>
          ${task}${done}</div>`;
    }

    function renderTaskForm() {
      const k = st.task;
      const targets = st.chat?.data?.targets || { kind: 'internal', people: [] };
      const service = targets.kind === 'service';
      const people = targets.people.map((p) => `<option value="${esc(p.email)}"${k.assignee === p.email ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
      const prios = PRIORITIES.map((p) => `<option value="${p}"${k.priority === p ? ' selected' : ''}>${esc(t(`rt.p.${p}`))}</option>`).join('');
      return `<form class="mk-form cn-task" data-cn-taskform data-nodraft>
          <div class="mk-label">＋ ${esc(t(service ? 'cn.taskService' : 'cn.taskInternal'))}</div>
          <label class="field"><span>${esc(t('rt.title'))}</span><input class="search" name="title" maxlength="200" required value="${esc(k.title)}"></label>
          <label class="field"><span>${esc(t('rt.details'))}</span><textarea class="search" name="details" rows="4" maxlength="3000">${esc(k.details)}</textarea></label>
          <div class="cn-task__row">
            <label class="field"><span>${esc(t('rt.to'))}</span><select class="search" name="assigneeEmail"><option value="">${esc(t(service ? 'cn.toAnyMech' : 'cn.toNobody'))}</option>${people}</select></label>
            <label class="field"><span>${esc(t('rt.due'))}</span><input class="search" type="date" name="due" value="${esc(k.due)}"></label>
            <label class="field"><span>${esc(t('rt.priority'))}</span><select class="search" name="priority">${prios}</select></label>
          </div>
          <p class="muted jr-small">${esc(t('cn.taskFrom'))}</p>
          ${k.error ? `<p class="error" role="status">${esc(k.error)}</p>` : ''}
          <div class="cn-btns">
            <button type="submit" class="btn btn--primary btn--small"${k.busy ? ' disabled' : ''}>${esc(t('cn.taskCreate'))}</button>
            <button type="button" class="btn btn--small" data-cn-taskcancel>${esc(t('cn.cancel'))}</button>
          </div>
        </form>`;
    }

    /* ----------------------------------------------------------- События */

    // Сохранить введённое в форме задачи — перед перерисовкой (иначе пропадёт)
    function keepTask() {
      const form = document.querySelector('[data-cn-taskform]');
      if (!form || !st.task) return;
      const f = new FormData(form);
      Object.assign(st.task, { title: String(f.get('title') ?? st.task.title), details: String(f.get('details') ?? st.task.details), assignee: String(f.get('assigneeEmail') ?? ''), due: String(f.get('due') ?? ''), priority: String(f.get('priority') || 'normal') });
    }

    function onClick(event) {
      const el = event.target;
      const per = el.closest('[data-cn-period]');
      if (per) {
        st.period = per.dataset.cnPeriod;
        try { localStorage.setItem(PERIOD_KEY, st.period); } catch { /* приватный режим — не запомним */ }
        keepTask();
        load();
        return true;
      }
      const ask = el.closest('[data-cn-ask]');
      if (ask) { keepTask(); openChat(ask.dataset.cnAsk); return true; }
      const allTask = el.closest('[data-cn-alltask]');
      if (allTask && st.all.result) { openChat(allTask.dataset.cnAlltask, { taskBatch: st.all.result.batch }); return true; }
      if (el.closest('[data-cn-allclose]')) { st.all.result = null; st.all.error = null; redraw(); return true; }
      if (el.closest('[data-cn-close]')) { st.chat = null; st.task = null; st.done = null; redraw(); return true; }
      if (el.closest('[data-cn-clear]')) { clearChat(); return true; }
      const quick = el.closest('[data-cn-quick]');
      if (quick) { send(t(`cn.q.${quick.dataset.cnQuick}`)); return true; }
      const task = el.closest('[data-cn-task]');
      if (task) {
        const msg = st.chat?.data?.messages.find((m) => String(m.id) === task.dataset.cnTask);
        if (msg) {
          startTask(msg);
          redraw();
          requestAnimationFrame(() => {
            // Форма — внутри ленты сообщений с прокруткой: показываем её целиком (или с начала, если не влезает)
            const form = document.querySelector('[data-cn-taskform]');
            const box = form?.closest('.cn-msgs');
            if (box) {
              const top = form.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
              box.scrollTop = Math.max(0, Math.min(top - 8, top + form.offsetHeight - box.clientHeight + 8));
            }
            form?.querySelector('[name="title"]')?.focus({ preventScroll: true });
          });
        }
        return true;
      }
      if (el.closest('[data-cn-taskcancel]')) { st.task = null; redraw(); return true; }
      return false;
    }

    function onSubmit(event) {
      const form = event.target;
      if (form.matches('[data-cn-send]')) {
        event.preventDefault();
        send(new FormData(form).get('text'));
        return true;
      }
      if (form.matches('[data-cn-all]')) {
        event.preventDefault();
        st.all.text = String(new FormData(form).get('text') || '');
        askAll();
        return true;
      }
      if (form.matches('[data-cn-taskform]')) {
        event.preventDefault();
        submitTask(form);
        return true;
      }
      return false;
    }

    // Введённый текст храним в состоянии: перерисовка (ответ пришёл, цифры обновились) его не сотрёт
    function onInput(event) {
      const el = event.target.closest?.('[data-cn-input]');
      if (!el) return false;
      if (el.dataset.cnInput === 'all') st.all.text = el.value;
      else if (st.chat) st.chat.draft = el.value;
      return true;
    }

    // Пока открыт разговор, идёт запрос или что-то набрано — фоновое обновление экран не перерисовывает
    const canRefresh = () => !st.chat && !st.task && !st.all.sending && !st.all.text.trim() && !document.activeElement?.closest?.('.cn');

    return { load, render, onClick, onSubmit, onInput, canRefresh, openChat };
  }

  window.STAFF_COUNCIL = { create };
})();
