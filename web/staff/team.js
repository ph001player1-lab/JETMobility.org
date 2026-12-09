/*
 * Вкладка «👥 Персонал» (только владелец и админ): все сотрудники компании — люди из «Доступов»,
 * ИИ-сотрудники (помощники отделов и боты) и скрипт «Охранник».
 * Разделы: Структура (отделы и кто в них), Сотрудники (список с фильтром по типу), Помощники
 * (шесть мест руководителей отделов), Совет (появится, когда наймём помощников).
 * Карточка сотрудника: статус (работает / приостановлен / уволен — действует сразу), у ИИ —
 * модель (Haiku / Sonnet / Opus), глубина, лимит в месяц и расход. Тексты — i18n (tm.*).
 */
(function () {
  'use strict';

  const VIEWS = ['structure', 'staff', 'heads', 'council'];
  const KINDS = ['all', 'person', 'ai', 'script'];
  const TYPE_ICON = { person: '👤', ai: '🤖', script: '⚙' };
  const STATUS_ICON = { active: '🟢', paused: '⏸️', fired: '⛔', vacant: '＋' };
  const N_MARK = ['', '①', '②', '③', '④', '⑤', '⑥'];
  const VIEW_KEY = 'jr_team_view';

  function create(ctx) {
    const { api, t, esc } = ctx;
    const saved = (() => { try { return localStorage.getItem(VIEW_KEY); } catch { return null; } })();
    const st = {
      view: VIEWS.includes(saved) ? saved : 'structure',
      kind: 'all',
      data: null, failed: null, loading: false,
      open: null, busy: false, msg: null
    };

    /* ------------------------------------------------------------ Данные */

    async function load() {
      st.loading = true;
      try {
        st.data = await api('/team');
        st.failed = null;
      } catch {
        st.failed = t('app.loadFailed');
      }
      st.loading = false;
      ctx.rerender();
    }

    const errText = (err) => (t(`tm.err.${err.code}`) !== `tm.err.${err.code}` ? t(`tm.err.${err.code}`) : t('tm.err.failed'));

    async function call(path, body, ok) {
      if (st.busy) return;
      st.busy = true;
      st.msg = null;
      ctx.rerender();
      try {
        st.data = await api(path, { body });
        st.msg = { ok: true, text: ok };
      } catch (err) {
        st.msg = { ok: false, text: errText(err) };
      }
      st.busy = false;
      ctx.rerender();
    }

    /* --------------------------------------------------------- Помощники */

    const keyOf = (x) => `${x.kind}:${x.id}`;
    const all = () => (st.data ? [...st.data.people, ...st.data.ai] : []);
    const find = (key) => all().find((x) => keyOf(x) === key) || null;
    const nameOf = (x) => (x.kind === 'person' ? x.name : `${x.n ? `${N_MARK[x.n]} ` : ''}${t(`tm.ai.${x.id}`)}`);
    const deptName = (id) => t(`tm.dept.${id}`);
    const deptIcon = (id) => st.data?.depts.find((d) => d.id === id)?.icon || '';
    const modelShort = (id) => (/haiku/.test(id || '') ? 'haiku' : /sonnet/.test(id || '') ? 'sonnet' : /opus/.test(id || '') ? 'opus' : '');
    // Метка модели: полная «Sonnet (средняя)» или короткая «Sonnet» (в структуре, где мало места)
    const modelBadge = (id, short = false) => {
      const m = modelShort(id);
      const label = short ? m.charAt(0).toUpperCase() + m.slice(1) : t(`tm.model.${m}`);
      return m ? `<span class="tm-model tm-model--${m}" title="${esc(t(`tm.model.${m}`))}">${esc(label)}</span>` : '';
    };
    const statusPill = (s) => `<span class="tm-status tm-status--${esc(s)}">${STATUS_ICON[s] || ''} ${esc(t(`tm.status.${s}`))}</span>`;
    const typeBadge = (k) => `<span class="tm-type tm-type--${esc(k)}">${TYPE_ICON[k]} ${esc(t(`tm.type.${k}`))}</span>`;
    const usd = (n) => `$${Number(n || 0).toFixed(2)}`;
    const roleText = (p) => (p.main ? t('tm.mainAdmin') : p.roleName || t('tm.role.admin'));
    const face = (x) => {
      if (x.kind === 'person') {
        const letters = String(x.name || '?').replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
        return `<span class="tm-face tm-face--person" aria-hidden="true">${esc(letters)}</span>`;
      }
      return `<span class="tm-face tm-face--${esc(x.kind === 'script' ? 'script' : x.tier)} tm-dept--${esc(x.dept)}" aria-hidden="true">${x.kind === 'script' ? '⚙' : x.tier === 'head' ? '🤖' : '🛸'}</span>`;
    };

    /* ------------------------------------------------------------ Экран */

    function render() {
      if (st.failed) return `<div class="tm">${renderHead()}<p class="empty">${esc(st.failed)}</p></div>`;
      if (!st.data) return `<div class="tm">${renderHead()}<p class="empty">${esc(t('app.loading'))}</p></div>`;
      const body = st.view === 'staff' ? renderStaff() : st.view === 'heads' ? renderHeads() : st.view === 'council' ? renderCouncil() : renderStructure();
      return `<div class="tm">${renderHead()}${renderCard()}${body}</div>`;
    }

    function renderHead() {
      const chips = VIEWS.map((v) => `<button type="button" class="chip" data-tm-view="${v}" aria-pressed="${st.view === v}">${esc(t(`tm.v.${v}`))}</button>`).join('');
      let stats = '';
      if (st.data) {
        const people = st.data.people.filter((p) => p.status === 'active').length;
        const ai = st.data.ai.filter((x) => x.kind === 'ai' && x.status === 'active').length;
        const vacant = st.data.ai.filter((x) => x.status === 'vacant').length;
        const spent = st.data.ai.reduce((sum, x) => sum + (x.month?.usd || 0), 0);
        stats = `<ul class="tm-stats">
          <li><b>${people}</b><span>👤 ${esc(t('tm.st.people'))}</span></li>
          <li><b>${ai}</b><span>🤖 ${esc(t('tm.st.ai'))}</span></li>
          <li><b>${vacant}</b><span>＋ ${esc(t('tm.st.vacant'))}</span></li>
          <li><b>${esc(usd(spent))}</b><span>${esc(t('tm.st.spent'))}</span></li>
        </ul>`;
      }
      return `<section class="card tm-head">
        <h2>👥 ${esc(t('tab.team'))}</h2>
        <p class="muted">${esc(t('tm.lead'))}</p>
        <div class="chips">${chips}</div>${stats}
      </section>`;
    }

    // Кнопка сотрудника (открывает карточку)
    const member = (x, { model = true } = {}) => `<button type="button" class="tm-m tm-m--${esc(x.kind)}${x.status === 'vacant' ? ' is-vacant' : ''}${st.open === keyOf(x) ? ' is-open' : ''}" data-tm-open="${esc(keyOf(x))}">
        ${face(x)}<span class="tm-m__name">${esc(nameOf(x))}</span>
        ${x.kind === 'ai' && model ? modelBadge(x.model, true) : ''}<span class="tm-m__st" title="${esc(t(`tm.status.${x.status}`))}">${STATUS_ICON[x.status] || ''}</span>
      </button>`;

    function renderStructure() {
      const d = st.data;
      const top = d.people.filter((p) => p.dept === 'top');
      const depts = d.depts.map((dep) => {
        const head = d.ai.find((x) => x.tier === 'head' && x.dept === dep.id);
        const people = d.people.filter((p) => p.dept === dep.id);
        const bots = d.ai.filter((x) => x.tier !== 'head' && x.dept === dep.id);
        return `<section class="card tm-dept tm-dept--${esc(dep.id)}">
          <h3>${dep.icon} ${esc(deptName(dep.id))}</h3>
          <div class="tm-dept__head">${head ? member(head) : ''}</div>
          ${people.length ? `<div class="mk-label">👤 ${esc(t('tm.people'))}</div><div class="tm-ms">${people.map((p) => member(p)).join('')}</div>` : ''}
          ${bots.length ? `<div class="mk-label">🤖 ${esc(t('tm.bots'))}</div><div class="tm-ms">${bots.map((x) => member(x)).join('')}</div>` : ''}
          ${!people.length && !bots.length ? `<p class="muted jr-small">${esc(t('tm.deptAlone'))}</p>` : ''}
        </section>`;
      }).join('');
      const other = (dept) => {
        const list = d.people.filter((p) => p.dept === dept);
        return list.length ? `<section class="card tm-other"><h3>${esc(deptName(dept))}</h3><div class="tm-ms">${list.map((p) => member(p)).join('')}</div></section>` : '';
      };
      return `<section class="card tm-top">
          <div class="mk-label">${esc(deptName('top'))}</div>
          <div class="tm-ms">${top.map((p) => member(p)).join('')}</div>
          <div class="tm-council">🏛 ${esc(t('tm.council'))} <span class="muted jr-small">${esc(t('tm.councilSoon'))}</span></div>
          <p class="muted jr-small">${esc(t('tm.rule'))}</p>
        </section>
        <div class="tm-depts">${depts}</div>
        ${other('none')}${other('outside')}`;
    }

    function renderStaff() {
      const chips = KINDS.map((k) => `<button type="button" class="chip" data-tm-kind="${k}" aria-pressed="${st.kind === k}">${k === 'all' ? '' : `${TYPE_ICON[k]} `}${esc(t(`tm.k.${k}`))}</button>`).join('');
      const list = all().filter((x) => st.kind === 'all' || x.kind === st.kind);
      const order = { active: 0, paused: 1, vacant: 2, fired: 3 };
      list.sort((a, z) => (order[a.status] - order[z.status]) || (a.kind === z.kind ? 0 : a.kind === 'person' ? -1 : 1));
      const rows = list.map((x) => {
        const sub = x.kind === 'person' ? `${esc(roleText(x))} · ${esc(deptName(x.dept))}` : `${deptIcon(x.dept)} ${esc(deptName(x.dept))}`;
        const right = x.kind === 'ai' ? `${modelBadge(x.model)}${x.built ? ` <span class="muted jr-small">${esc(usd(x.month?.usd))} ${esc(t('tm.perMonth'))}</span>` : ''}`
          : x.kind === 'script' ? `<span class="muted jr-small">${esc(t('tm.holds', { n: x.month?.holds || 0 }))}</span>` : '';
        return `<li><button type="button" class="tm-row${st.open === keyOf(x) ? ' is-open' : ''}" data-tm-open="${esc(keyOf(x))}">
          ${face(x)}
          <span class="tm-row__main"><b>${esc(nameOf(x))}</b><span class="muted jr-small">${sub}</span></span>
          <span class="tm-row__side">${typeBadge(x.kind)}${statusPill(x.status)}${right}</span>
        </button></li>`;
      }).join('');
      return `<section class="card tm-staff">
        <div class="chips">${chips}</div>
        <ul class="tm-rows">${rows || `<li class="muted">${esc(t('tm.none'))}</li>`}</ul>
      </section>`;
    }

    function renderHeads() {
      const heads = st.data.ai.filter((x) => x.tier === 'head').map((x) => `<section class="card tm-headcard tm-dept--${esc(x.dept)}">
          <div class="tm-headcard__top">${face(x)}<div><h3>${esc(nameOf(x))}</h3><div class="muted jr-small">${deptIcon(x.dept)} ${esc(deptName(x.dept))}</div></div>${statusPill(x.status)}</div>
          <p>${esc(t(`tm.does.${x.id}`))}</p>
          <div>${modelBadge(x.model)}</div>
          <button type="button" class="btn btn--small" data-tm-open="${esc(keyOf(x))}">⚙ ${esc(t('tm.settings'))}</button>
        </section>`).join('');
      return `<p class="muted tm-note">${esc(t('tm.headsLead'))}</p><div class="tm-heads">${heads}</div>`;
    }

    function renderCouncil() {
      return `<section class="card tm-soon"><h3>🏛 ${esc(t('tm.council'))}</h3><p>${esc(t('tm.councilText'))}</p><p class="muted jr-small">${esc(t('tm.councilSoon'))}</p></section>`;
    }

    /* ----------------------------------------------------------- Карточка */

    function renderCard() {
      const x = st.open ? find(st.open) : null;
      if (!x) return '';
      const msg = st.msg ? `<p class="md-status is-${st.msg.ok ? 'ok' : 'error'}" role="status">${esc(st.msg.text)}</p>` : '';
      const sub = x.kind === 'person' ? `${esc(roleText(x))} · ${esc(deptName(x.dept))}` : `${deptIcon(x.dept)} ${esc(deptName(x.dept))}`;
      return `<section class="card tm-card" data-tm-card aria-label="${esc(nameOf(x))}">
        <div class="tm-card__top">${face(x)}
          <div class="tm-card__title"><h3>${esc(nameOf(x))}</h3><div class="muted jr-small">${sub}</div><div class="tm-card__badges">${typeBadge(x.kind)}${statusPill(x.status)}</div></div>
          <button type="button" class="icon-btn icon-btn--plain" data-tm-close aria-label="${esc(t('tm.close'))}">×</button></div>
        ${x.kind !== 'person' ? `<p>${esc(t(`tm.does.${x.id}`))}</p>` : ''}
        ${renderStatus(x)}
        ${x.kind === 'ai' ? renderAi(x) : ''}
        ${x.kind === 'script' ? renderScript(x) : ''}
        ${x.kind === 'person' ? `<p class="muted jr-small">${esc(t(x.connected ? 'tm.personNote' : 'tm.notConnected'))}</p><button type="button" class="btn btn--small" data-goto="access">🔐 ${esc(t('tm.toAccess'))}</button>` : ''}
        ${msg}
      </section>`;
    }

    function renderStatus(x) {
      if (x.status === 'vacant') {
        return `<p class="tm-vacant">＋ ${esc(t('tm.vacantText', { step: x.tier === 'head' ? 5 : 4 }))}</p>`;
      }
      let lock = '';
      if (x.main) lock = t('tm.lockMain');
      else if (x.me) lock = t('tm.lockSelf');
      const btns = ['active', 'paused', 'fired'].map((s) => `<button type="button" class="btn btn--small tm-sbtn tm-sbtn--${s}" data-tm-status="${s}" aria-pressed="${x.status === s}"${lock || st.busy ? ' disabled' : ''}>${STATUS_ICON[s]} ${esc(t(`tm.set.${s}`))}</button>`).join('');
      const hint = x.kind === 'person' ? t('tm.statusPerson') : x.kind === 'script' ? t('tm.statusScript') : t('tm.statusAi');
      return `<div class="mk-label">${esc(t('tm.status'))}</div>
        <div class="tm-sbtns">${btns}</div>
        <p class="muted jr-small">${esc(lock || hint)}</p>`;
    }

    function renderAi(x) {
      const models = (st.data.models || []).map((m) => `<option value="${esc(m.id)}"${x.model === m.id ? ' selected' : ''}>${esc(t(`tm.model.${modelShort(m.id)}`))}</option>`).join('');
      const depths = (x.depths || []).map((d) => `<option value="${esc(d)}"${x.depth === d ? ' selected' : ''}>${esc(t(`tm.depth.${d || 'as'}`))}</option>`).join('');
      const spent = x.built ? `<ul class="tm-spent">
          <li><span>${esc(t('tm.today'))}</span><b>${esc(usd(x.today?.usd))}</b><span class="muted jr-small">${esc(t('tm.requests', { n: x.today?.requests || 0 }))}</span></li>
          <li><span>${esc(t('tm.month'))}</span><b>${esc(usd(x.month?.usd))}${x.budgetUsd ? ` ${esc(t('tm.of'))} ${esc(usd(x.budgetUsd))}` : ''}</b><span class="muted jr-small">${esc(t('tm.requests', { n: x.month?.requests || 0 }))}</span></li>
        </ul>${x.ready === false && x.status === 'active' ? `<p class="error jr-small">⚠️ ${esc(t(`tm.reason.${x.reason}`) !== `tm.reason.${x.reason}` ? t(`tm.reason.${x.reason}`) : t('tm.reason.other'))}</p>` : ''}` : '';
      // Без черновика: поля сохраняются сразу, а черновик после сохранения вернул бы старый ввод
      return `<form class="mk-form tm-ai" data-tm-ai="${esc(x.id)}" data-nodraft>
          <label class="field"><span>${esc(t('tm.model'))}</span><select class="search" name="model">${models}</select></label>
          <p class="muted jr-small">${esc(t('tm.modelHint'))}</p>
          <label class="field"><span>${esc(t('tm.depth'))}</span><select class="search" name="depth">${depths}</select></label>
          <label class="field"><span>${esc(t('tm.budget'))}</span><input class="search" name="budgetUsd" inputmode="decimal" value="${esc(x.budgetUsd ?? 0)}"></label>
          <p class="muted jr-small">${esc(t('tm.budgetHint'))}</p>
          <p class="muted jr-small">🔑 ${esc(t(x.ownKey ? 'tm.keyOwn' : 'tm.keyShared'))}</p>
          <button type="submit" class="btn btn--primary btn--small"${st.busy ? ' disabled' : ''}>${esc(t('tm.save'))}</button>
        </form>${spent}`;
    }

    function renderScript(x) {
      return `<ul class="tm-spent">
          <li><span>${esc(t('tm.holdsMonth'))}</span><b>${x.month?.holds || 0}</b></li>
          <li><span>${esc(t('tm.releasesMonth'))}</span><b>${x.month?.releases || 0}</b></li>
        </ul>
        <p class="muted jr-small">${esc(t('tm.scriptNote'))}</p>
        <button type="button" class="btn btn--small" data-goto="settings">⚙ ${esc(t('tm.toGuard'))}</button>`;
    }

    /* ----------------------------------------------------------- События */

    function setStatus(status) {
      const x = find(st.open);
      if (!x || x.status === status) return;
      if (status !== 'active' && !window.confirm(t(`tm.ask.${status}`, { name: nameOf(x) }))) return;
      call('/team/status', { kind: x.kind, id: x.id, status }, t(`tm.done.${status}`));
    }

    function onClick(event) {
      const el = event.target;
      const v = el.closest('[data-tm-view]');
      if (v) {
        st.view = v.dataset.tmView;
        try { localStorage.setItem(VIEW_KEY, st.view); } catch { /* приватный режим — не запомним */ }
        ctx.rerender();
        return true;
      }
      const k = el.closest('[data-tm-kind]');
      if (k) { st.kind = k.dataset.tmKind; ctx.rerender(); return true; }
      if (el.closest('[data-tm-close]')) { st.open = null; st.msg = null; ctx.rerender(); return true; }
      const s = el.closest('[data-tm-status]');
      if (s) { setStatus(s.dataset.tmStatus); return true; }
      const o = el.closest('[data-tm-open]');
      if (o) {
        const key = o.dataset.tmOpen;
        st.msg = null;
        st.open = st.open === key ? null : key;
        ctx.rerender();
        if (st.open) requestAnimationFrame(() => document.querySelector('[data-tm-card]')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
        return true;
      }
      return false;
    }

    function onSubmit(event) {
      const form = event.target.closest('[data-tm-ai]');
      if (!form) return false;
      event.preventDefault();
      const f = new FormData(form);
      call('/team/ai', { id: form.dataset.tmAi, model: f.get('model'), depth: f.get('depth'), budgetUsd: f.get('budgetUsd') }, t('tm.saved'));
      return true;
    }

    // Пока открыта карточка или идёт сохранение — фоновое обновление экран не перерисовывает
    const canRefresh = () => !st.busy && !st.open;

    return { load, render, onClick, onSubmit, canRefresh };
  }

  window.STAFF_TEAM = { create };
})();
