/*
 * «🪪 Персонал» → карточка ИИ-сотрудника: «📋 Должностная инструкция» и (у ИИ-агента) «🎯 Цели на месяц».
 *   - ИИ-агент: инструкция целиком — его главный промпт в «Совете»; меняется полностью, история правок,
 *     прошлую версию можно вернуть. Неизменные правила (только смотрит, не пишет клиентам первым…) — поверх.
 *   - ИИ-бот: основа записана в программе (показана словами, не меняется) + «Дополнения от админа».
 *     У Консультанта ① дополнения — его «Стиль общения» и «Когда передавать менеджеру» (ниже в карточке).
 *   - Скрипт-бот: только его правила словами.
 *   - Цели: 1–5 показателей из списка отдела и план на месяц; факт и прогноз портал считает сам
 *     (server/src/teamGoals.js). Подсказка в поле плана — факт прошлого месяца.
 * compact(goals) — короткий вид целей для плитки агента в «🏛 Совете» (council.js).
 * Тексты — i18n (tj.*, tg.*).
 */
(function () {
  'use strict';

  const STATUS_ICON = { ok: '🟢', risk: '🟠', bad: '🔴', none: '⚪' };
  const MAX_GOALS = 5;

  function create(ctx) {
    const { api, t, esc } = ctx;
    const st = {
      // draft — то, что сейчас набрано в поле (перерисовка не теряет ввод), null — как сохранено
      job: { id: null, data: null, failed: false, busy: false, msg: null, preview: null, draft: null },
      goals: { id: null, month: null, data: null, failed: false, busy: false, msg: null, edit: false, draft: [] }
    };

    const locale = () => (ctx.locale ? ctx.locale() : 'ru-RU');
    const has = (key) => t(key) !== key;
    const errText = (err, prefix) => (has(`${prefix}.err.${err?.code}`) ? t(`${prefix}.err.${err.code}`) : t('tm.err.failed'));
    const num = (v, digits = 0) => Number(v || 0).toLocaleString(locale(), { maximumFractionDigits: digits });
    const when = (iso) => new Date(iso).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const monthName = (m) => {
      const [y, mo] = String(m).split('-').map(Number);
      return new Date(Date.UTC(y, mo - 1, 1)).toLocaleString(locale(), { month: 'long', year: 'numeric', timeZone: 'UTC' });
    };

    /** Значение показателя с единицей */
    function fmt(unit, v) {
      if (v === null || v === undefined) return '—';
      switch (unit) {
        case 'thb': return `${num(v)} ฿`;
        case 'pct': return `${num(v)} %`;
        case 'min': return t('tg.u.min', { n: num(v) });
        case 'h': return t('tg.u.h', { n: num(v, 1) });
        case 'usd': return `$${num(v, 2)}`;
        default: return num(v, 1);
      }
    }
    const metricName = (id) => (has(`tg.m.${id}`) ? t(`tg.m.${id}`) : id);

    /* ---------------------------------------------------------- Загрузка */

    async function loadJob(id) {
      st.job = { id, data: null, failed: false, busy: false, msg: null, preview: null, draft: null };
      ctx.rerender();
      try {
        const r = await api(`/team/job?id=${encodeURIComponent(id)}`);
        if (st.job.id === id) st.job.data = r.job;
      } catch {
        if (st.job.id === id) st.job.failed = true;
      }
      ctx.rerender();
    }

    async function loadGoals(id, month = '') {
      const same = st.goals.id === id;
      st.goals = { id, month: month || null, data: same && month === st.goals.month ? st.goals.data : null, failed: false, busy: false, msg: null, edit: false, draft: [] };
      ctx.rerender();
      try {
        const r = await api(`/team/goals?id=${encodeURIComponent(id)}${month ? `&month=${encodeURIComponent(month)}` : ''}`);
        if (st.goals.id === id) { st.goals.data = r; st.goals.month = r.month; }
      } catch {
        if (st.goals.id === id) st.goals.failed = true;
      }
      ctx.rerender();
    }

    /** Открыли карточку: подгрузить инструкцию (ИИ) и цели (ИИ-агент) */
    function prepare(x) {
      if (!x || x.kind !== 'ai') return;
      loadJob(x.id);
      if (x.tier === 'head') loadGoals(x.id);
    }

    /* -------------------------------------------------------- Инструкция */

    const lines = (key) => t(key).split('\n').filter(Boolean).map((l) => `<li>${esc(l)}</li>`).join('');

    function renderVersions(j, kind) {
      const rows = j.versions.map((v) => `<li class="tj-ver">
          <span>${esc(t('tj.by', { at: when(v.at), by: v.by || '—', n: num(v.chars) }))}${v.current ? ` · <b>${esc(t('tj.current'))}</b>` : ''}</span>
          <span class="tj-ver__btns">
            <button type="button" class="btn btn--small" data-tj-view="${v.id}">${esc(t('tj.view'))}</button>
            ${v.current ? '' : `<button type="button" class="btn btn--small" data-tj-restore="${v.id}"${st.job.busy ? ' disabled' : ''}>${esc(t('tj.restore'))}</button>`}
          </span>
        </li>`).join('');
      const first = kind === 'agent' ? `<li class="tj-ver"><span class="muted">${esc(t('tj.first'))}</span></li>` : '';
      const p = st.job.preview;
      const preview = p ? `<div class="tj-preview"><div class="muted jr-small">${esc(t('tj.by', { at: when(p.at), by: p.by || '—', n: num(p.text.length) }))}</div><pre>${esc(p.text || t('tj.empty'))}</pre>
          <button type="button" class="btn btn--small" data-tj-hide>${esc(t('tj.hide'))}</button></div>` : '';
      if (!rows && !first) return '';
      return `<details class="tj-hist"${p ? ' open' : ''}><summary>🕘 ${esc(t('tj.history', { n: j.versions.length }))}</summary><ul class="tj-vers">${rows}${first}</ul>${preview}</details>`;
    }

    function renderJob(x) {
      const head = `<div class="mk-label">${esc(t('tj.title'))}</div>`;
      if (x.kind === 'script') return `${head}<ul class="tj-base">${lines(`tj.base.${x.id}`)}</ul><p class="muted jr-small">${esc(t('tj.scriptNote'))}</p>`;
      if (x.kind !== 'ai') return '';
      const j = st.job.id === x.id ? st.job : null;
      const clientHead = x.id === 'client' ? `<div class="tj-box"><div class="muted jr-small">🔒 ${esc(t('tj.base'))}</div><ul class="tj-base">${lines('tj.base.client')}</ul></div>
          <p class="muted jr-small">${esc(t('tj.clientNote'))}</p>
          <button type="button" class="btn btn--small" data-goto="settings" data-goto-set="kb">📚 ${esc(t('tj.toKb'))}</button>` : '';
      if (!j || (!j.data && !j.failed)) return `${head}${clientHead}<p class="muted">${esc(t('app.loading'))}</p>`;
      if (j.failed) return `${head}${clientHead}<p class="error">${esc(t('app.loadFailed'))}</p>`;
      const d = j.data;
      const text = j.draft ?? d.text;
      const msg = j.msg ? `<p class="md-status is-${j.msg.ok ? 'ok' : 'error'}" role="status">${esc(j.msg.text)}</p>` : '';
      if (d.kind === 'client') {
        // Проверка «нужен ли ответ» перед напоминанием в группу: основа словами + своё поле с версиями
        const p = d.proposal;
        const prop = p ? `<div class="tj-prop">
            <div><b>💡 ${esc(t('tj.prop.title'))}</b> <span class="muted jr-small">${esc(when(p.at))}</span></div>
            ${p.reason ? `<p class="muted jr-small">${esc(p.reason)}</p>` : ''}
            <pre>${esc(p.text)}</pre>
            <div class="tj-btns">
              <button type="button" class="btn btn--primary btn--small" data-tj-prop="apply" data-id="${p.id}"${j.busy ? ' disabled' : ''}>✓ ${esc(t('tj.prop.apply'))}</button>
              <button type="button" class="btn btn--small" data-tj-prop="reject" data-id="${p.id}"${j.busy ? ' disabled' : ''}>✕ ${esc(t('tj.prop.reject'))}</button>
            </div></div>` : '';
        return `${head}${clientHead}
          <div class="mk-label tj-sub">${esc(t('tj.reply.title'))}</div>
          <div class="tj-box"><div class="muted jr-small">🔒 ${esc(t('tj.base'))}</div><ul class="tj-base">${lines('tj.base.reply_check')}</ul></div>
          ${prop}
          <form class="mk-form tj-form" data-tj-form="${esc(x.id)}" data-nodraft>
            <label class="field"><span>✍️ ${esc(t('tj.reply.add'))}</span>
              <textarea class="search" name="text" rows="5" maxlength="${d.max}" placeholder="${esc(t('tj.addPh.client'))}" data-tj-input>${esc(text)}</textarea></label>
            <p class="muted jr-small">${esc(t('tj.reply.hint', { max: num(d.max) }))}</p>
            <div class="tj-btns"><button type="submit" class="btn btn--primary btn--small"${j.busy ? ' disabled' : ''}>💾 ${esc(t('tj.save'))}</button></div>
          </form>
          ${msg}
          ${renderVersions(d, 'bot')}`;
      }
      if (d.kind === 'agent') {
        return `${head}
          <p class="muted jr-small">${esc(t('tj.agentLead'))}</p>
          <form class="mk-form tj-form" data-tj-form="${esc(x.id)}" data-nodraft>
            <textarea class="search tj-text" name="text" rows="16" maxlength="${d.max}" data-tj-input>${esc(text)}</textarea>
            <div class="tj-row"><span class="muted jr-small" data-tj-count>${esc(t('tj.chars', { n: num(text.length), max: num(d.max) }))}</span></div>
            <div class="tj-btns">
              <button type="submit" class="btn btn--primary btn--small"${j.busy ? ' disabled' : ''}>💾 ${esc(t('tj.save'))}</button>
              ${d.custom ? `<button type="button" class="btn btn--small" data-tj-reset${j.busy ? ' disabled' : ''}>↺ ${esc(t('tj.reset'))}</button>` : ''}
            </div>
          </form>
          ${msg}
          <div class="tj-box"><div class="muted jr-small">${esc(t('tj.fixed'))}</div><ul class="tj-base">${lines('tj.fixedList')}</ul></div>
          ${renderVersions(d, 'agent')}`;
      }
      return `${head}
        <div class="tj-box"><div class="muted jr-small">🔒 ${esc(t('tj.base'))}</div><ul class="tj-base">${lines(`tj.base.${x.id}`)}</ul></div>
        <form class="mk-form tj-form" data-tj-form="${esc(x.id)}" data-nodraft>
          <label class="field"><span>✍️ ${esc(t('tj.add'))}</span>
            <textarea class="search" name="text" rows="5" maxlength="${d.max}" placeholder="${esc(t(`tj.addPh.${x.id}`))}" data-tj-input>${esc(text)}</textarea></label>
          <p class="muted jr-small">${esc(t('tj.addHint', { max: num(d.max) }))}</p>
          <div class="tj-btns"><button type="submit" class="btn btn--primary btn--small"${j.busy ? ' disabled' : ''}>💾 ${esc(t('tj.save'))}</button></div>
        </form>
        ${msg}
        ${renderVersions(d, 'bot')}`;
    }

    async function saveJob(id, body, okKey) {
      if (st.job.busy) return;
      st.job.busy = true;
      st.job.msg = null;
      ctx.rerender();
      try {
        const r = await api('/team/job', { body: { id, ...body } });
        if (st.job.id === id) { st.job.data = r.job; st.job.preview = null; st.job.draft = null; st.job.msg = { ok: true, text: t(okKey) }; }
      } catch (err) {
        st.job.msg = { ok: false, text: errText(err, 'tj') };
      }
      st.job.busy = false;
      ctx.rerender();
    }

    async function decide(proposal, decision) {
      if (st.job.busy) return;
      st.job.busy = true;
      st.job.msg = null;
      ctx.rerender();
      try {
        const r = await api('/team/job/proposal', { body: { id: st.job.id, proposal, decision } });
        st.job.data = r.job;
        st.job.draft = null;
        st.job.msg = { ok: true, text: t(decision === 'apply' ? 'tj.prop.applied' : 'tj.prop.rejected') };
      } catch (err) {
        st.job.msg = { ok: false, text: errText(err, 'tj') };
      }
      st.job.busy = false;
      ctx.rerender();
    }

    async function viewVersion(v) {
      try {
        st.job.preview = await api(`/team/job/version?id=${encodeURIComponent(st.job.id)}&v=${encodeURIComponent(v)}`);
      } catch {
        st.job.msg = { ok: false, text: t('app.loadFailed') };
      }
      ctx.rerender();
    }

    /* ------------------------------------------------------------- Цели */

    function goalLine(g, { compact = false } = {}) {
      const down = g.dir === 'down';
      const status = `${STATUS_ICON[g.status] || '⚪'} ${t(`tg.st.${g.status}${down && g.status !== 'none' ? '.down' : ''}`)}`;
      const factPlan = t(down ? 'tg.factDown' : 'tg.factPlan', { fact: fmt(g.unit, g.fact), plan: fmt(g.unit, g.plan) });
      const width = g.fact === null || !g.plan ? 0 : Math.max(2, Math.min(100, Math.round((g.fact / g.plan) * 100)));
      if (compact) {
        return `<li class="tg-c is-${esc(g.status)}"><span>${STATUS_ICON[g.status] || '⚪'} ${esc(metricName(g.metric))}</span><b>${esc(fmt(g.unit, g.fact))} / ${esc(fmt(g.unit, g.plan))}</b></li>`;
      }
      let tail = '';
      if (g.agg === 'now') tail = t('tg.now');
      else if (g.agg === 'rate') tail = t('tg.rate');
      else if (g.forecast !== null && g.forecast !== g.fact) tail = t('tg.forecast', { v: fmt(g.unit, g.forecast) });
      return `<li class="tg-goal is-${esc(g.status)}${down ? ' is-down' : ''}">
          <div class="tg-goal__top"><b>${esc(metricName(g.metric))}</b><span class="tg-goal__st">${esc(status)}</span></div>
          <div class="tg-bar" aria-hidden="true"><span style="width:${width}%"></span></div>
          <div class="muted jr-small">${esc(factPlan)}${tail ? ` · ${esc(tail)}` : ''}</div>
        </li>`;
    }

    /** Короткий вид целей — для плитки агента в «Совете» */
    function compact(summary) {
      if (!summary) return '';
      if (!summary.goals?.length) return `<p class="muted jr-small tg-cnone">🎯 ${esc(t('tg.noneShort'))}</p>`;
      return `<div class="tg-cbox"><div class="mk-label">🎯 ${esc(t('tg.short', { month: monthName(summary.month), d: summary.elapsed, n: summary.days }))}</div>
        <ul class="tg-clist">${summary.goals.map((g) => goalLine(g, { compact: true })).join('')}</ul></div>`;
    }

    function renderEdit(d) {
      const g = st.goals;
      const used = new Set(g.draft.map((r) => r.metric));
      const rows = g.draft.map((r, i) => {
        const def = d.catalog.find((c) => c.id === r.metric);
        const opts = d.catalog.map((c) => `<option value="${esc(c.id)}"${c.id === r.metric ? ' selected' : ''}${c.id !== r.metric && used.has(c.id) ? ' disabled' : ''}>${esc(metricName(c.id))}</option>`).join('');
        const last = def && def.last !== null && def.last !== undefined ? t('tg.last', { v: fmt(def.unit, def.last) }) : def?.agg === 'now' ? t('tg.nowHint') : t('tg.noLast');
        return `<li class="tg-erow">
            <label class="field"><span>${esc(t('tg.metric'))}</span><select class="search" data-tg-metric="${i}">${opts}</select></label>
            <label class="field"><span>${esc(t(def?.dir === 'down' ? 'tg.planDown' : 'tg.plan'))}${def ? ` (${esc(t(`tg.unit.${def.unit}`))})` : ''}</span>
              <input class="search" inputmode="decimal" data-tg-plan="${i}" value="${esc(r.plan)}" placeholder="${esc(def && def.last !== null && def.last !== undefined ? String(def.last) : '')}"></label>
            <p class="muted jr-small">${esc(last)}</p>
            <button type="button" class="btn btn--small" data-tg-remove="${i}">✕ ${esc(t('tg.remove'))}</button>
          </li>`;
      }).join('');
      return `<form class="mk-form tg-form" data-tg-form data-nodraft>
          <ul class="tg-erows">${rows}</ul>
          ${g.draft.length < Math.min(MAX_GOALS, d.catalog.length) ? `<button type="button" class="btn btn--small" data-tg-add>＋ ${esc(t('tg.addRow'))}</button>` : ''}
          <p class="muted jr-small">${esc(t('tg.editHint'))}</p>
          <div class="tj-btns">
            <button type="submit" class="btn btn--primary btn--small"${g.busy ? ' disabled' : ''}>💾 ${esc(t('tg.save'))}</button>
            <button type="button" class="btn btn--small" data-tg-cancel>${esc(t('tg.cancel'))}</button>
          </div>
        </form>`;
    }

    function renderGoals(x) {
      if (x.tier !== 'head') return '';
      const head = `<div class="mk-label">${esc(t('tg.title'))}</div>`;
      const g = st.goals.id === x.id ? st.goals : null;
      if (!g || (!g.data && !g.failed)) return `${head}<p class="muted">${esc(t('app.loading'))}</p>`;
      if (g.failed) return `${head}<p class="error">${esc(t('app.loadFailed'))}</p>`;
      const d = g.data;
      const months = d.months.map((m) => `<button type="button" class="chip" data-tg-month="${esc(m)}" aria-pressed="${m === d.month}">${esc(monthName(m))}</button>`).join('');
      const msg = g.msg ? `<p class="md-status is-${g.msg.ok ? 'ok' : 'error'}" role="status">${esc(g.msg.text)}</p>` : '';
      let body;
      if (g.edit) body = renderEdit(d);
      else if (d.goals.length) {
        const when = d.state === 'current' ? t('tg.day', { d: d.elapsed, n: d.days }) : d.state === 'future' ? t('tg.future') : t('tg.past');
        body = `<p class="muted jr-small">${esc(when)}</p><ul class="tg-list">${d.goals.map((x2) => goalLine(x2)).join('')}</ul>
          ${d.editable ? `<button type="button" class="btn btn--small" data-tg-edit>✏️ ${esc(t('tg.edit'))}</button>` : ''}`;
      } else {
        body = `<p class="muted">${esc(t(d.editable ? 'tg.none' : 'tg.nonePast'))}</p>
          ${d.editable ? `<div class="tj-btns"><button type="button" class="btn btn--primary btn--small" data-tg-edit>＋ ${esc(t('tg.set'))}</button>
            ${d.prevGoals.length ? `<button type="button" class="btn btn--small" data-tg-copy>⤵ ${esc(t('tg.copy'))}</button>` : ''}</div>` : ''}`;
      }
      return `${head}<div class="chips tg-months">${months}</div>${body}${msg}<p class="muted jr-small">${esc(t('tg.hint'))}</p>`;
    }

    function startEdit(copy = false) {
      const d = st.goals.data;
      if (!d) return;
      const src = copy ? d.prevGoals : d.goals.length ? d.goals : [];
      st.goals.draft = src.filter((r) => d.catalog.some((c) => c.id === r.metric)).map((r) => ({ metric: r.metric, plan: String(r.plan) }));
      if (!st.goals.draft.length) addRow();
      st.goals.edit = true;
      st.goals.msg = null;
      ctx.rerender();
    }

    function addRow() {
      const d = st.goals.data;
      const used = new Set(st.goals.draft.map((r) => r.metric));
      const next = d.catalog.find((c) => !used.has(c.id));
      if (next && st.goals.draft.length < MAX_GOALS) st.goals.draft.push({ metric: next.id, plan: '' });
    }

    async function saveGoals() {
      const g = st.goals;
      if (g.busy) return;
      g.busy = true;
      g.msg = null;
      ctx.rerender();
      try {
        const r = await api('/team/goals', { body: { id: g.id, month: g.data.month, goals: g.draft.map((x) => ({ metric: x.metric, plan: x.plan })) } });
        if (st.goals.id === g.id) { st.goals.data = r; st.goals.edit = false; st.goals.msg = { ok: true, text: t('tg.saved') }; }
      } catch (err) {
        st.goals.msg = { ok: false, text: errText(err, 'tg') };
      }
      st.goals.busy = false;
      ctx.rerender();
      ctx.onGoalsSaved?.();
    }

    /* ----------------------------------------------------------- События */

    function render(x) {
      const goals = renderGoals(x);
      const job = renderJob(x);
      return `${goals ? `<section class="bp-sec tg-sec">${goals}</section>` : ''}${job ? `<section class="bp-sec tj-sec">${job}</section>` : ''}`;
    }

    function onClick(event) {
      const el = event.target;
      const m = el.closest('[data-tg-month]');
      if (m && st.goals.id) { loadGoals(st.goals.id, m.dataset.tgMonth); return true; }
      if (el.closest('[data-tg-edit]')) { startEdit(false); return true; }
      if (el.closest('[data-tg-copy]')) { startEdit(true); return true; }
      if (el.closest('[data-tg-cancel]')) { st.goals.edit = false; st.goals.msg = null; ctx.rerender(); return true; }
      if (el.closest('[data-tg-add]')) { addRow(); ctx.rerender(); return true; }
      const rm = el.closest('[data-tg-remove]');
      if (rm) { st.goals.draft.splice(Number(rm.dataset.tgRemove), 1); ctx.rerender(); return true; }
      const pr = el.closest('[data-tj-prop]');
      if (pr) {
        if (pr.dataset.tjProp === 'reject' || window.confirm(t('tj.prop.ask'))) decide(Number(pr.dataset.id), pr.dataset.tjProp);
        return true;
      }
      const v = el.closest('[data-tj-view]');
      if (v) { viewVersion(v.dataset.tjView); return true; }
      if (el.closest('[data-tj-hide]')) { st.job.preview = null; ctx.rerender(); return true; }
      const r = el.closest('[data-tj-restore]');
      if (r) {
        if (window.confirm(t('tj.askRestore'))) saveJob(st.job.id, { restore: Number(r.dataset.tjRestore) }, 'tj.restored');
        return true;
      }
      if (el.closest('[data-tj-reset]')) {
        if (window.confirm(t('tj.askReset'))) saveJob(st.job.id, { text: '' }, 'tj.restored');
        return true;
      }
      return false;
    }

    function onSubmit(event) {
      const jf = event.target.closest('[data-tj-form]');
      if (jf) {
        event.preventDefault();
        saveJob(jf.dataset.tjForm, { text: new FormData(jf).get('text') }, 'tj.saved');
        return true;
      }
      if (event.target.closest('[data-tg-form]')) {
        event.preventDefault();
        saveGoals();
        return true;
      }
      return false;
    }

    // Поля целей — в черновик (перерисовка не теряет ввод); счётчик знаков инструкции — без перерисовки
    function onInput(event) {
      const el = event.target;
      if (el.matches?.('[data-tg-plan]')) { const row = st.goals.draft[Number(el.dataset.tgPlan)]; if (row) row.plan = el.value; return true; }
      if (el.matches?.('[data-tj-input]')) {
        st.job.draft = el.value;
        const c = el.closest('form')?.querySelector('[data-tj-count]');
        if (c && st.job.data) c.textContent = t('tj.chars', { n: num(el.value.length), max: num(st.job.data.max) });
        return true;
      }
      return false;
    }

    function onChange(event) {
      const el = event.target;
      if (!el.matches?.('[data-tg-metric]')) return false;
      const row = st.goals.draft[Number(el.dataset.tgMetric)];
      if (row) { row.metric = el.value; row.plan = ''; }
      ctx.rerender();
      return true;
    }

    // Пока правят цели или инструкцию — фоновое обновление экран не перерисовывает
    const editing = () => st.goals.edit || st.job.busy || st.goals.busy || st.job.draft !== null
      || Boolean(document.activeElement?.matches?.('[data-tj-input], [data-tg-plan]'));

    return { prepare, render, compact, onClick, onSubmit, onInput, onChange, editing, fmt };
  }

  window.STAFF_TEAMJOB = { create };
})();
