/*
 * Вкладка «🪪 Персонал» (только владелец и админ): все сотрудники компании — люди из «Доступов»,
 * 🧠 ИИ-агенты (по одному на отдел), 🤖 ИИ-боты (①–⑥) и ⚙ скрипт-боты «Охранник» и «Наблюдатель».
 * Разделы: Структура (отделы и кто в них), Сотрудники (список с фильтром по типу), Журнал (кто что
 * сделал — люди, ИИ и скрипт), Показатели (продуктивность и стоимость каждого за период),
 * ИИ-агенты (шесть руководителей отделов), 🏛 Совет ИИ-агентов (council.js, ctx.council).
 * Карточка сотрудника: статус (работает / приостановлен / уволен — действует сразу), у ИИ —
 * модель (Sonnet / Opus), глубина, лимит в месяц и расход. Ниже — настройки самого бота
 * (права, стиль Консультанта, пороги Охранника и т. п.): модуль botpanels.js (ctx.panels).
 * Тексты — i18n (tm.*).
 */
(function () {
  'use strict';

  const VIEWS = ['structure', 'staff', 'journal', 'metrics', 'motivation', 'heads', 'council', 'rules'];
  // Сортировка людей в «Показателях»
  const SORTS = { actions: (p) => p.actions, load: (p) => p.activeHours, taken: (p) => p.taken, pay: (p) => p.pay || 0 };
  const UNITS = ['days', 'hours'];
  // Тип сотрудника: человек, ИИ-агент, ИИ-бот, скрипт-бот (в журнале — люди / ИИ / скрипт, как на сервере)
  const KINDS = ['all', 'person', 'agent', 'bot', 'script'];
  const JKINDS = ['all', 'person', 'ai', 'script'];
  const TYPE_ICON = { person: '👤', agent: '🧠', bot: '🤖', ai: '🤖', script: '⚙' };
  const typeOf = (x) => (x.kind === 'ai' ? (x.tier === 'head' ? 'agent' : 'bot') : x.kind);
  const STATUS_ICON = { active: '🟢', paused: '⏸️', fired: '⛔', vacant: '＋' };
  const N_MARK = ['', '①', '②', '③', '④', '⑤', '⑥', '⑦'];
  const VIEW_KEY = 'jr_team_view';
  // Период журнала: [сколько дней назад начало, сколько дней назад конец] по времени Пхукета
  const PERIODS = { today: [0, 0], yesterday: [1, 1], week: [6, 0], month: [29, 0] };
  const DAY_MS = 86400000;
  const bkkDay = (back) => new Date(Date.now() + 7 * 3600000 - back * DAY_MS).toISOString().slice(0, 10);
  const RECENT_DAYS = 7;
  const RECENT_SHOWN = 6;

  function create(ctx) {
    const { api, t, esc } = ctx;
    const saved = (() => { try { return localStorage.getItem(VIEW_KEY); } catch { return null; } })();
    const st = {
      view: VIEWS.includes(saved) ? saved : 'structure',
      kind: 'all',
      data: null, failed: null, loading: false,
      open: null, busy: false, msg: null,
      // журнал: период, кто, тип; data — ответ сервера для key (период + фильтры)
      jr: { period: 'week', who: '', kind: 'all', data: null, key: null, loading: false, failed: false },
      // последние действия в открытой карточке: { key, data }
      recent: { key: null, data: null, failed: false },
      // показатели: период и сортировка людей; data — ответ сервера для key (периода)
      mt: { period: 'month', sort: 'actions', data: null, key: null, loading: false, failed: false }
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
      // Карточку просили открыть снаружи (из «Игры»): теперь данные есть — подгрузить «Последние действия»
      if (st.pendingOpen) {
        const x = find(st.pendingOpen);
        st.pendingOpen = null;
        if (x && x.status !== 'vacant') { loadRecent(actorOf(x)); if (ctx.panels) ctx.panels.prepare(x); job?.prepare(x); }
        if (x) requestAnimationFrame(() => document.querySelector('[data-tm-card]')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
      }
      ctx.rerender();
      if (st.view === 'journal') loadJournal(true);
      if (st.view === 'metrics') loadMetrics(true);
      if (st.view === 'council') council?.load(true);
      if (st.view === 'motivation') motivation?.load(true);
    }

    /* ------------------------------------------------------------ Журнал */

    function journalQuery(period, who, kind) {
      const [from, to] = PERIODS[period] || PERIODS.week;
      const q = new URLSearchParams({ from: bkkDay(from), to: bkkDay(to) });
      if (who) q.set('who', who);
      if (kind && kind !== 'all') q.set('kind', kind);
      return q.toString();
    }

    // force — обновить тот же период (фоновое обновление); иначе грузим, только если фильтр сменился
    async function loadJournal(force = false) {
      const key = journalQuery(st.jr.period, st.jr.who, st.jr.kind);
      if (!force && (st.jr.key === key || st.jr.loading)) return;
      if (st.jr.key !== key) st.jr.data = null;
      st.jr.key = key;
      st.jr.loading = true;
      ctx.rerender();
      try {
        const data = await api(`/team/journal?${key}`);
        if (st.jr.key === key) { st.jr.data = data; st.jr.failed = false; }
      } catch {
        if (st.jr.key === key) st.jr.failed = true;
      }
      st.jr.loading = false;
      ctx.rerender();
    }

    async function loadMetrics(force = false) {
      const [from, to] = PERIODS[st.mt.period] || PERIODS.month;
      const key = new URLSearchParams({ from: bkkDay(from), to: bkkDay(to) }).toString();
      if (!force && (st.mt.key === key || st.mt.loading)) return;
      if (st.mt.key !== key) st.mt.data = null;
      st.mt.key = key;
      st.mt.loading = true;
      ctx.rerender();
      try {
        const data = await api(`/team/metrics?${key}`);
        if (st.mt.key === key) { st.mt.data = data; st.mt.failed = false; }
      } catch {
        if (st.mt.key === key) st.mt.failed = true;
      }
      st.mt.loading = false;
      ctx.rerender();
    }

    // Как считать людей: по дням (по умолчанию) или по часам смены — настройка на сервере, общая для всех
    async function setUnit(unit) {
      if (!UNITS.includes(unit) || st.mt.data?.unit === unit || st.mt.saving) return;
      st.mt.saving = true;
      ctx.rerender();
      try {
        await api('/team/metrics/unit', { body: { unit } });
        st.mt.saving = false;
        await loadMetrics(true);
      } catch {
        st.mt.saving = false;
        st.mt.failed = true;
        ctx.rerender();
      }
    }

    // Последние действия сотрудника — для его карточки (неделя, несколько строк)
    async function loadRecent(who) {
      const key = journalQuery('week', who, 'all');
      if (st.recent.key === key) return;
      st.recent = { key, data: null, failed: false };
      try {
        const data = await api(`/team/journal?${key}`);
        if (st.recent.key === key) st.recent.data = data;
      } catch {
        if (st.recent.key === key) st.recent.failed = true;
      }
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
    // Ключ сотрудника в журнале: p:12 — человек, ai:client — ИИ, script:guard — скрипт
    const actorOf = (x) => (x.kind === 'person' ? `p:${x.id}` : `${x.kind}:${x.id}`);
    const byActor = (actor) => all().find((x) => actorOf(x) === actor) || null;
    const all = () => (st.data ? [...st.data.people, ...st.data.ai] : []);
    const find = (key) => all().find((x) => keyOf(x) === key) || null;
    const nameOf = (x) => (x.kind === 'person' ? x.name : `${x.n ? `${N_MARK[x.n]} ` : ''}${t(`tm.ai.${x.id}`)}`);
    const deptName = (id) => t(`tm.dept.${id}`);
    const deptIcon = (id) => st.data?.depts.find((d) => d.id === id)?.icon || '';
    const modelShort = (id) => (/sonnet/.test(id || '') ? 'sonnet' : /opus/.test(id || '') ? 'opus' : '');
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
      return `<span class="tm-face tm-face--${esc(x.kind === 'script' ? 'script' : x.tier)} tm-dept--${esc(x.dept)}" aria-hidden="true">${TYPE_ICON[typeOf(x)]}</span>`;
    };

    // «📋 Должностная инструкция» и «🎯 Цели» в карточке ИИ-сотрудника — свой модуль (teamjob.js)
    const job = window.STAFF_TEAMJOB ? window.STAFF_TEAMJOB.create({ api, t, esc, locale: ctx.locale, rerender: () => ctx.rerender() }) : null;

    // «🏛 Совет ИИ-агентов» — свой модуль (council.js)
    const council = window.STAFF_COUNCIL ? window.STAFF_COUNCIL.create({
      api, t, esc, face, nameOf, modelBadge, deptName, deptIcon,
      goals: (summary) => (job ? job.compact(summary) : ''),
      agentOf: (dept) => st.data?.ai.find((x) => x.tier === 'head' && x.dept === dept) || null,
      locale: ctx.locale,
      rerender: () => ctx.rerender()
    }) : null;

    // «💰 Мотивация» менеджеров — свой модуль (motivation.js)
    const motivation = window.STAFF_MOTIVATION ? window.STAFF_MOTIVATION.create({
      api, t, esc, locale: ctx.locale, people: () => st.data?.people || [], rerender: () => ctx.rerender()
    }) : null;

    /* ------------------------------------------------------------ Экран */

    function render() {
      if (st.failed) return `<div class="tm">${renderHead()}<p class="empty">${esc(st.failed)}</p></div>`;
      if (!st.data) return `<div class="tm">${renderHead()}<p class="empty">${esc(t('app.loading'))}</p></div>`;
      const body = st.view === 'staff' ? renderStaff() : st.view === 'journal' ? renderJournal() : st.view === 'metrics' ? renderMetrics()
        : st.view === 'heads' ? renderHeads() : st.view === 'council' ? renderCouncil() : st.view === 'rules' ? renderRules()
          : st.view === 'motivation' ? (motivation ? motivation.render() : '') : renderStructure();
      return `<div class="tm">${renderHead()}${renderCard()}${body}</div>`;
    }

    function renderHead() {
      const chips = VIEWS.map((v) => `<button type="button" class="chip" data-tm-view="${v}" aria-pressed="${st.view === v}">${esc(t(`tm.v.${v}`))}</button>`).join('');
      let stats = '';
      if (st.data) {
        const people = st.data.people.filter((p) => p.status === 'active').length;
        const agents = st.data.ai.filter((x) => typeOf(x) === 'agent' && x.status === 'active').length;
        const bots = st.data.ai.filter((x) => typeOf(x) === 'bot' && x.status === 'active').length;
        const scripts = st.data.ai.filter((x) => x.kind === 'script' && x.status === 'active').length;
        const vacant = st.data.ai.filter((x) => x.status === 'vacant').length;
        const spent = st.data.ai.reduce((sum, x) => sum + (x.month?.usd || 0), 0);
        stats = `<ul class="tm-stats">
          <li><b>${people}</b><span>👤 ${esc(t('tm.st.people'))}</span></li>
          <li><b>${agents}</b><span>🧠 ${esc(t('tm.st.agents'))}</span></li>
          <li><b>${bots}</b><span>🤖 ${esc(t('tm.st.bots'))}</span></li>
          <li><b>${scripts}</b><span>⚙ ${esc(t('tm.st.scripts'))}</span></li>
          ${vacant ? `<li><b>${vacant}</b><span>＋ ${esc(t('tm.st.vacant'))}</span></li>` : ''}
          <li><b>${esc(usd(spent))}</b><span>${esc(t('tm.st.spent'))}</span></li>
        </ul>`;
      }
      return `<section class="card tm-head">
        <h2>🪪 ${esc(t('tab.team'))}</h2>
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
      // Админ над владельцем: сначала админы, потом владельцы
      const top = d.people.filter((p) => p.dept === 'top').sort((a, b) => (a.roleId === 'admin' ? 0 : 1) - (b.roleId === 'admin' ? 0 : 1));
      // Скрипты, которые подчиняются напрямую админу (с 13.12 таких нет: Наблюдатель — в отделе Кадровика)
      const direct = d.ai.filter((x) => x.kind === 'script' && x.dept === 'top');
      const depts = d.depts.map((dep) => {
        const head = d.ai.find((x) => x.tier === 'head' && x.dept === dep.id);
        const people = d.people.filter((p) => p.dept === dep.id && !p.outside);
        // Внештатные (агенты с кабинетом — под Маркетологом)
        const outside = d.people.filter((p) => p.dept === dep.id && p.outside);
        const bots = d.ai.filter((x) => x.tier !== 'head' && x.dept === dep.id);
        return `<section class="card tm-dept tm-dept--${esc(dep.id)}">
          <h3>${dep.icon} ${esc(deptName(dep.id))}</h3>
          <div class="tm-dept__head">${head ? member(head) : ''}</div>
          ${people.length ? `<div class="mk-label">👤 ${esc(t('tm.people'))}</div><div class="tm-ms">${people.map((p) => member(p)).join('')}</div>` : ''}
          ${bots.length ? `<div class="mk-label">${esc(t('tm.bots'))}</div><div class="tm-ms">${bots.map((x) => member(x)).join('')}</div>` : ''}
          ${outside.length ? `<div class="mk-label">🤝 ${esc(t('tm.outsideIn'))}</div><div class="tm-ms">${outside.map((p) => member(p)).join('')}</div>` : ''}
          ${!people.length && !bots.length && !outside.length ? `<p class="muted jr-small">${esc(t('tm.deptAlone'))}</p>` : ''}
        </section>`;
      }).join('');
      const other = (dept) => {
        const list = d.people.filter((p) => p.dept === dept);
        return list.length ? `<section class="card tm-other"><h3>${esc(deptName(dept))}</h3><div class="tm-ms">${list.map((p) => member(p)).join('')}</div></section>` : '';
      };
      return `<section class="card tm-top">
          <div class="mk-label">${esc(deptName('top'))}</div>
          <div class="tm-ms">${top.map((p) => member(p)).join('')}</div>
          ${direct.length ? `<div class="mk-label">${esc(t('tm.direct'))}</div><div class="tm-ms">${direct.map((x) => member(x)).join('')}</div>` : ''}
          <button type="button" class="tm-council" data-tm-view="council">🏛 ${esc(t('tm.council'))} <span class="muted jr-small">${esc(t('tm.councilOpen'))}</span></button>
          <p class="muted jr-small">${esc(t('tm.rule'))}</p>
        </section>
        <div class="tm-depts">${depts}</div>
        ${other('none')}${other('outside')}`;
    }

    function renderStaff() {
      const chips = KINDS.map((k) => `<button type="button" class="chip" data-tm-kind="${k}" aria-pressed="${st.kind === k}">${k === 'all' ? '' : `${TYPE_ICON[k]} `}${esc(t(`tm.k.${k}`))}</button>`).join('');
      const list = all().filter((x) => st.kind === 'all' || typeOf(x) === st.kind);
      const order = { active: 0, paused: 1, vacant: 2, fired: 3 };
      list.sort((a, z) => (order[a.status] - order[z.status]) || (a.kind === z.kind ? 0 : a.kind === 'person' ? -1 : 1));
      const rows = list.map((x) => {
        const sub = x.kind === 'person' ? `${esc(roleText(x))} · ${esc(deptName(x.dept))}` : `${deptIcon(x.dept)} ${esc(deptName(x.dept))}`;
        const right = x.kind === 'ai' ? `${modelBadge(x.model)}${x.built ? ` <span class="muted jr-small">${esc(usd(x.month?.usd))} ${esc(t('tm.perMonth'))}</span>` : ''}`
          : x.id === 'observer' ? `<span class="muted jr-small">${esc(t('tm.obsToday', { n: x.observer?.today || 0 }))}</span>`
            : x.kind === 'script' ? `<span class="muted jr-small">${esc(t('tm.holds', { n: x.month?.holds || 0 }))}</span>` : '';
        return `<li><button type="button" class="tm-row${st.open === keyOf(x) ? ' is-open' : ''}" data-tm-open="${esc(keyOf(x))}">
          ${face(x)}
          <span class="tm-row__main"><b>${esc(nameOf(x))}</b><span class="muted jr-small">${sub}</span></span>
          <span class="tm-row__side">${typeBadge(typeOf(x))}${statusPill(x.status)}${right}</span>
        </button></li>`;
      }).join('');
      return `<section class="card tm-staff">
        <div class="chips">${chips}</div>
        <ul class="tm-rows">${rows || `<li class="muted">${esc(t('tm.none'))}</li>`}</ul>
      </section>`;
    }

    /* ------------------------------------------------------- Журнал: текст */

    const tOr = (key, fallback, vars) => { const v = t(key, vars); return v === key ? fallback : v; };
    const chName = (c) => t(`tm.j.ch.${c === 'telegram' ? 'telegram' : 'whatsapp'}`);
    const times = (n) => (n > 1 ? ` ×${n}` : '');
    const thb = (n) => `${Number(n || 0).toLocaleString('ru-RU')} ฿`;
    const ACC = { 'staff.create': 'staffCreate', 'staff.update': 'staffUpdate', 'staff.delete': 'staffDelete', 'staff.status': 'staffStatus',
      'staff.avatar': 'staffAvatar', 'role.create': 'roleCreate', 'role.update': 'roleUpdate', 'role.delete': 'roleDelete' };

    /** Действие из журнала → [значок, текст] (без имени того, кто сделал) */
    function evLine(e) {
      const plate = e.plate ? ` ${e.plate}` : '';
      const req = e.requestId ? ` №${e.requestId}` : '';
      switch (e.type) {
        case 'status': return [{ rent: '🔑', free: '↩️', reserve: '🔖', service: '🔧' }[e.status] || '🚗', `${tOr(`tm.j.st.${e.status}`, e.status)}${plate}${e.cancelled ? ` · ${t('tm.j.cancelled')}` : ''}`];
        case 'shift_start': return ['📲', t('tm.j.shiftStart')];
        case 'shift_end': return ['🏁', t('tm.j.shiftEnd')];
        case 'group': return ['📲', `${t('tm.j.group')}: ${tOr(`tm.j.gk.${e.kind}`, e.kind)}${(e.plates || []).length ? ` ${e.plates.join(', ')}` : ''}`];
        case 'doc': return ['✍️', `${tOr(`tm.j.doc.${e.kind}`, t('tm.j.doc.other'))}${e.number ? ` №${e.number}` : ''}`];
        case 'money': return [e.dir === 'out' ? '💵' : '💰', `${t(e.dir === 'out' ? 'tm.j.moneyOut' : 'tm.j.moneyIn')} ${thb(e.thb)}${plate}`];
        case 'expense': return ['🧾', `${t('tm.j.expense')} ${thb(e.thb)}${e.category ? ` — ${tOr(`op.cat.${e.category}`, e.category)}` : ''}`];
        case 'request_taken': return ['✋', `${t('tm.j.taken')}${req}`];
        case 'photo': return ['📸', `${t('tm.j.photo')}${plate}${times(e.n)}`];
        case 'reply': return ['💬', `${t('tm.j.reply', { ch: chName(e.channel) })}${times(e.n)}`];
        case 'stage': return ['📊', `${t('tm.j.request')}${req}: ${tOr(`rq.stage.${e.stage}`, e.stage)}`];
        case 'check': return ['🔍', `${t('tm.j.check')}${e.plate ? ` ${e.plate}` : ''} → ${tOr(`tm.j.st.${e.status}`, e.status)}`];
        case 'req_note': return [{ comment: '🗨️', handover: '🤝', decline: '🙅', release: '↩️', merge: '🔗' }[e.kind] || '📝', `${tOr(`tm.j.rn.${e.kind}`, e.kind)}${req}`];
        case 'task': {
          const what = e.kind === 'create' ? t('tm.j.taskCreate') : e.kind === 'comment' ? t('tm.j.comment') : String(e.kind).startsWith('stage_') ? tOr(`rt.stage.${e.kind.slice(6)}`, e.kind.slice(6)) : e.kind;
          return ['🗂', `${t('tm.j.task')} №${e.taskId}: ${what}`];
        }
        case 'svc': {
          const what = e.kind === 'create' ? t('tm.j.taskCreate') : e.kind === 'comment' ? t('tm.j.comment') : e.kind === 'assign' ? t('tm.j.assign') : String(e.kind).startsWith('stage_') ? tOr(`sv.stage.${e.kind.slice(6)}`, e.kind.slice(6)) : e.kind;
          return ['🔧', `${t('tm.j.svc')} №${e.jobId}: ${what}`];
        }
        case 'fleet': return ['🚗', `${tOr(`tm.j.fl.${e.action}`, t('tm.j.fl.update'))}${plate}`];
        case 'km_auto': return ['📏', `${t('tm.j.kmAuto')}${plate}`];
        case 'crm': return ['📇', t(e.kind === 'note' ? 'tm.j.crmNote' : 'tm.j.crmEdit')];
        case 'access': return ['🔐', tOr(`tm.j.acc.${ACC[e.action] || ''}`, t('tm.j.acc.other'))];
        case 'ticket': return [e.kind === 'bug' ? '🐞' : '💡', t(e.kind === 'bug' ? 'tm.j.ticketBug' : 'tm.j.ticketIdea')];
        case 'guard_decide': return [e.action === 'release' ? '✅' : '⛔', e.action === 'release' ? t('tm.j.guardRelease', { ch: chName(e.channel) }) : t('tm.j.guardBlock', { ch: chName(e.channel), p: tOr(`tm.j.for.${String(e.action).replace('block_', '')}`, '') })];
        case 'guard_asked': return ['🛡', `${t('tm.j.guardAsked', { ch: chName(e.channel) })}${req}`];
        case 'guard_held': return ['🛡', `${t('tm.j.guardHeld', { ch: chName(e.channel) })}: ${tOr(`bt.g.r.${e.reason}`, e.reason, { d: e.d || '' })}`];
        case 'bot_reply': return ['💬', `${t('tm.j.botReply', { ch: chName(e.channel) })}${times(e.n)}`];
        case 'bot_request': return ['📨', `${t('tm.j.botRequest')}${req} (${chName(e.channel)})`];
        case 'ai_error': return ['⚠️', `${t('tm.j.aiError')}${times(e.n)}`];
        case 'analyst': return [{ link: '🔗', status: '✅', field: '✍️', merge: '🧩', pay: '💰', expense: '🧾', obs: '👁' }[e.kind] || '🔎', `${tOr(`tm.j.an.${e.kind}`, e.kind)}${e.undone ? ` · ${t('tm.j.cancelled')}` : ''}`];
        case 'ai_task': {
          const who = e.for ? byActor(e.for) : null;
          return ['🧠', `${tOr(`tm.j.p.${e.purpose}`, t('tm.j.p.other'))}${times(e.n)}${who ? ` · ${t('tm.j.forWhom', { name: nameOf(who) })}` : ''}${e.usd ? ` · $${Number(e.usd).toFixed(e.usd < 0.1 ? 3 : 2)}` : ''}`];
        }
        default: return ['•', e.type];
      }
    }

    const hhmm = (iso) => new Date(Date.parse(iso) + 7 * 3600000).toISOString().slice(11, 16);
    const dayOf = (iso) => new Date(Date.parse(iso) + 7 * 3600000).toISOString().slice(0, 10);
    const dayTitle = (day) => {
      if (day === bkkDay(0)) return t('tm.j.today');
      if (day === bkkDay(1)) return t('tm.j.yesterday');
      const [y, m, d] = day.split('-');
      return `${d}.${m}.${y}`;
    };

    // Строки журнала; withActor — показывать, кто сделал (в карточке сотрудника не нужно)
    function journalRows(events, withActor = true) {
      let day = '';
      return events.map((e) => {
        const head = dayOf(e.at) !== day ? `<li class="tm-jday">${esc(dayTitle(day = dayOf(e.at)))}</li>` : '';
        const x = byActor(e.actor);
        const [icon, text] = evLine(e);
        const who = withActor ? (x ? `${face(x)}<b class="tm-jrow__who">${esc(nameOf(x))}</b>` : '') : '';
        return `${head}<li class="tm-jrow"><time datetime="${esc(e.at)}">${esc(hhmm(e.at))}</time>${who}<span class="tm-jrow__what">${icon} ${esc(text)}</span></li>`;
      }).join('');
    }

    function renderJournal() {
      const jr = st.jr;
      const periods = Object.keys(PERIODS).map((p) => `<button type="button" class="chip" data-tm-period="${p}" aria-pressed="${jr.period === p}">${esc(t(`tm.j.per.${p}`))}</button>`).join('');
      const kinds = JKINDS.map((k) => `<button type="button" class="chip" data-tm-jkind="${k}" aria-pressed="${jr.kind === k}">${k === 'all' ? '' : `${TYPE_ICON[k]} `}${esc(t(`tm.k.${k}`))}</button>`).join('');
      const counts = jr.data?.counts || {};
      // «Кто»: сначала те, у кого есть действия за период, потом остальные
      const option = (x) => { const a = actorOf(x); return `<option value="${esc(a)}"${jr.who === a ? ' selected' : ''}>${esc(nameOf(x))}${counts[a] ? ` · ${counts[a]}` : ''}</option>`; };
      const group = (label, list) => (list.length ? `<optgroup label="${esc(label)}">${list.map(option).join('')}</optgroup>` : '');
      const sorted = (list) => [...list].sort((a, z) => (counts[actorOf(z)] || 0) - (counts[actorOf(a)] || 0));
      const people = sorted(st.data.people), script = st.data.ai.filter((x) => x.kind === 'script');
      const agents = sorted(st.data.ai.filter((x) => typeOf(x) === 'agent' && x.status !== 'vacant'));
      const bots = sorted(st.data.ai.filter((x) => typeOf(x) === 'bot' && x.status !== 'vacant'));
      const who = `<label class="field tm-jwho"><span>${esc(t('tm.j.who'))}</span><select class="search" data-tm-who>
          <option value="">${esc(t('tm.j.everyone'))}</option>${group(t('tm.k.person'), people)}${group(t('tm.k.agent'), agents)}${group(t('tm.k.bot'), bots)}${group(t('tm.k.script'), script)}
        </select></label>`;
      let list;
      if (jr.failed) list = `<p class="error">${esc(t('app.loadFailed'))}</p>`;
      else if (!jr.data) list = `<p class="muted">${esc(t('app.loading'))}</p>`;
      else if (!jr.data.events.length) list = `<p class="muted">${esc(t('tm.j.empty'))}</p>`;
      else list = `<p class="muted jr-small">${esc(t('tm.j.total', { n: jr.data.total }))}${jr.data.more ? ` · ${esc(t('tm.j.more', { n: jr.data.events.length }))}` : ''}</p><ol class="tm-jlist">${journalRows(jr.data.events)}</ol>`;
      return `<section class="card tm-journal">
        <h3>${esc(t('tm.v.journal'))}</h3>
        <p class="muted jr-small">${esc(t('tm.j.lead'))}</p>
        <div class="chips">${periods}</div>
        <div class="tm-jfilters"><div class="chips">${kinds}</div>${who}</div>
        ${list}
      </section>`;
    }

    function renderRecent(x) {
      const r = st.recent;
      let body;
      if (r.failed) body = `<p class="error jr-small">${esc(t('app.loadFailed'))}</p>`;
      else if (!r.data) body = `<p class="muted jr-small">${esc(t('app.loading'))}</p>`;
      else if (!r.data.events.length) body = `<p class="muted jr-small">${esc(t('tm.j.emptyWeek'))}</p>`;
      else body = `<ol class="tm-jlist tm-jlist--short">${journalRows(r.data.events.slice(0, RECENT_SHOWN), false)}</ol>`;
      return `<div class="mk-label">📜 ${esc(t('tm.j.recent'))}${r.data ? ` · ${esc(t('tm.j.week', { n: r.data.total }))}` : ''}</div>
        ${body}
        <button type="button" class="btn btn--small" data-tm-alljournal="${esc(actorOf(x))}">📜 ${esc(t('tm.j.all'))}</button>`;
    }

    /* -------------------------------------------------------- Показатели */

    // Копейки ИИ: меньше цента — «< $0.01», меньше бата — «< 1 ฿» (а не «$0.00» и «0 ฿»)
    const usdS = (n) => (n > 0 && n < 0.005 ? '< $0.01' : usd(n));
    const thbS = (n) => (n > 0 && n < 0.5 ? '< 1 ฿' : thb(Math.round(n)));
    const num = (n, digits = 0) => Number(n || 0).toLocaleString(ctx.locale?.() || 'ru-RU', { maximumFractionDigits: digits });
    // Ячейка показателя; пустое (0 / нет данных) — бледное
    const cell = (label, value, { dim = false, sub = '' } = {}) => `<div class="tm-mcell${dim ? ' is-dim' : ''}"><dt>${esc(label)}</dt><dd>${value}${sub ? `<small>${sub}</small>` : ''}</dd></div>`;
    const cnt = (label, n) => cell(label, esc(num(n)), { dim: !n });

    function personMetrics(p) {
      const x = byActor(p.actor);
      if (!x) return '';
      const byDays = st.mt.data.unit !== 'hours';
      // У главных админов из настроек сервера карточки в «Доступах» нет — и ставку там не указать
      const mainAdmin = p.actor.startsWith('p:main');
      let cost;
      if (p.pay && byDays) cost = cell(t('tm.m.cost'), esc(thb(p.pay)), { sub: esc(t('tm.m.dayRateX', { rate: num(p.dayRate), n: num(p.days) })) });
      else if (p.pay) cost = cell(t('tm.m.cost'), esc(thb(p.pay)), { sub: esc(t('tm.m.rate', { rate: num(p.rate), h: num(p.hours, 1) })) });
      else if (byDays) cost = cell(t('tm.m.cost'), '—', { dim: true, sub: p.dayRate || mainAdmin ? '' : esc(t('tm.m.noDayRate')) });
      else cost = cell(t('tm.m.cost'), '—', { dim: true, sub: !p.rate && mainAdmin ? '' : esc(t(p.rate ? 'tm.m.noShift' : 'tm.m.noRate')) });
      const hours = p.hours ? esc(t('tm.m.h', { n: num(p.hours, 1) })) : '—';
      // Загрузка — активное время (портал, действия, рабочие группы) в среднем за рабочий день
      const load = cell(t('tm.m.load'), p.activeHours ? esc(t('tm.m.perDay', { n: num(p.loadHours, 1) })) : '—', { dim: !p.activeHours,
        sub: p.activeHours ? esc(t('tm.m.loadPct', { pct: num(p.loadPct), h: num(p.activeHours, 1) })) : '' });
      return `<li class="tm-mrow">
        <button type="button" class="tm-mrow__who${st.open === keyOf(x) ? ' is-open' : ''}" data-tm-open="${esc(keyOf(x))}">${face(x)}<b>${esc(nameOf(x))}</b><span class="muted jr-small">${esc(roleText(x))}</span></button>
        <dl class="tm-mgrid">
          ${cnt(t('tm.m.days'), p.days)}
          ${load}
          ${byDays ? '' : cell(t('tm.m.hours'), hours, { dim: !p.hours, sub: p.shiftDays ? esc(t('tm.m.shifts', { n: p.shiftDays })) : '' })}
          ${cnt(t('tm.m.actions'), p.actions)}
          ${cnt(t('tm.m.taken'), p.taken)}
          ${cell(t('tm.m.wait'), p.waitAvg === null ? '—' : esc(t('tm.m.min', { n: num(p.waitAvg) })), { dim: p.waitAvg === null })}
          ${cnt(t('tm.m.booked'), p.booked)}
          ${cnt(t('tm.m.lost'), p.lost)}
          ${cnt(t('tm.m.replies'), p.replies)}
          ${cell(t('tm.m.issRet'), `${esc(num(p.issues))} / ${esc(num(p.returns))}`, { dim: !p.issues && !p.returns })}
          ${cnt(t('tm.m.ops'), p.ops)}
          ${cell(t('tm.m.tasks'), `${esc(num(p.tasksSet))} / ${esc(num(p.tasksDone))}`, { dim: !p.tasksSet && !p.tasksDone })}
          ${cost}
          ${cell(t('tm.m.aiFor'), p.aiRuns ? esc(usdS(p.aiUsd)) : '—', { dim: !p.aiRuns, sub: p.aiRuns ? esc(t('tm.requests', { n: p.aiRuns })) : '' })}
        </dl>
      </li>`;
    }

    function aiMetrics(m, x) {
      const cost = (what, n) => cell(t('tm.m.usd'), esc(usdS(m.usd)), { dim: !m.usd,
        sub: `≈ ${esc(thbS(m.usd * (st.mt.data.usdRate || 33)))}${n && m.usd ? ` · ${esc(t('tm.m.per', { usd: usdS(m.usd / n), what: t(what) }))}` : ''}` });
      let cells;
      if (x.id === 'client') {
        cells = `${cnt(t('tm.m.chats'), m.chats)}${cnt(t('tm.m.botReplies'), m.replies)}${cnt(t('tm.m.botRequests'), m.requests)}${cnt(t('tm.m.runs'), m.runs)}${cnt(t('tm.m.errors'), m.errors)}${cost('tm.m.perRequest', m.requests)}`;
      } else if (x.id === 'docs') {
        const top = (m.top || []).map((p) => `${esc(tOr(`tm.j.p.${p.purpose}`, p.purpose))} ×${esc(num(p.n))}`).join(', ');
        cells = `${cnt(t('tm.m.tasksAi'), m.runs)}${cnt(t('tm.m.helped'), m.people)}${cost('tm.m.perTask', m.runs)}${top ? `<div class="tm-mcell tm-mcell--wide"><dt>${esc(t('tm.m.top'))}</dt><dd><small>${top}</small></dd></div>` : ''}`;
      } else if (x.id === 'ledger') {
        // Рыночная оценка техники (раз в полгода, поиск объявлений): моделей, расход, ошибка
        const v = m.values;
        const verr = v?.status?.error ? `<br><span class="error">${esc(t('tm.m.valErr', { code: v.status.error.code || '' }))}${v.status.error.detail ? ` — ${esc(String(v.status.error.detail).slice(0, 160))}` : ''}</span>` : '';
        const vals = v ? `<div class="tm-mcell tm-mcell--wide"><dt>${esc(t('tm.m.values'))}</dt><dd><small>${esc(t('tm.m.valLine', { month: `${v.month.slice(5, 7)}.${v.month.slice(0, 4)}`, ok: num(v.ok), n: num(v.models), usd: usdS(v.usd), left: num(v.left) }))}${verr}</small></dd></div>` : '';
        cells = `${cnt(t('tm.m.ledRead'), m.read)}${cnt(t('tm.m.ledMoney'), m.money)}${cnt(t('tm.m.ledPhotos'), m.photos)}${cnt(t('tm.m.runs'), m.runs)}${cost('tm.m.perMoney', m.money)}${vals}`;
      } else if (x.id === 'dispatcher') {
        cells = `${cnt(t('tm.m.dspRead'), m.read)}${cnt(t('tm.m.dspRelevant'), m.relevant)}${cnt(t('tm.m.runs'), m.runs)}${cost('tm.m.perNote', m.read)}`;
      } else if (x.id === 'analyst') {
        // 🎯 Цель — к нулю (решение 14.12): неуверенность в ฿, ⚠ ошибки и предупреждения, пустые поля карточек
        const g = m.goal;
        const zero = esc(t('tm.m.goal0'));
        const goal = g ? `${cell(t('tm.m.anUnc'), esc(thbS(g.thb)), { dim: !g.thb, sub: zero })}${cell(t('tm.m.anWarn'), esc(`${num(g.errors)} / ${num(g.warnings)}`), { dim: !g.errors && !g.warnings, sub: zero })}${cell(t('tm.m.anEmpty'), esc(num(g.missing)), { dim: !g.missing, sub: zero })}` : '';
        cells = `${goal}${cnt(t('tm.m.anDone'), m.done)}${cnt(t('tm.m.anUndone'), m.undone)}${cnt(t('tm.m.runs'), m.runs)}${cost('tm.m.perAction', m.done)}`;
      } else if (x.id === 'inspector') {
        cells = `${cnt(t('tm.m.insKm'), m.km || 0)}${cnt(t('tm.m.insRead'), m.read)}${cnt(t('tm.m.insDamage'), m.damage)}${cnt(t('tm.m.insTasks'), m.tasks)}${cnt(t('tm.m.runs'), m.runs)}${cost('tm.m.perNote', m.read)}`;
      } else {
        cells = `${cnt(t('tm.m.answers'), m.runs)}${cnt(t('tm.m.helped'), m.people)}${cost('tm.m.perAnswer', m.runs)}`;
      }
      return `<li class="tm-mrow">
        <button type="button" class="tm-mrow__who${st.open === keyOf(x) ? ' is-open' : ''}" data-tm-open="${esc(keyOf(x))}">${face(x)}<b>${esc(nameOf(x))}</b>${modelBadge(x.model, true)}${x.status !== 'active' ? statusPill(x.status) : ''}</button>
        <dl class="tm-mgrid">${cells}</dl>
      </li>`;
    }

    function renderMetrics() {
      const mt = st.mt;
      const periods = Object.keys(PERIODS).map((p) => `<button type="button" class="chip" data-tm-mperiod="${p}" aria-pressed="${mt.period === p}">${esc(t(`tm.j.per.${p}`))}</button>`).join('');
      const cur = mt.data?.unit || 'days';
      const units = UNITS.map((u) => `<button type="button" class="chip" data-tm-munit="${u}" aria-pressed="${cur === u}"${mt.saving ? ' disabled' : ''}>${esc(t(`tm.m.u.${u}`))}</button>`).join('');
      const head = (stats) => `<section class="card tm-metrics">
          <h3>${esc(t('tm.v.metrics'))}</h3>
          <p class="muted jr-small">${esc(t('tm.m.lead'))}</p>
          <div class="chips">${periods}</div>
          <div class="chips"><span class="muted jr-small">${esc(t('tm.m.unit'))}</span>${units}</div>${stats}
        </section>`;
      if (mt.failed) return head(`<p class="error">${esc(t('app.loadFailed'))}</p>`);
      if (!mt.data) return head(`<p class="muted">${esc(t('app.loading'))}</p>`);
      const d = mt.data;
      const tt = d.totals;
      const stats = `<ul class="tm-stats tm-mstats">
          <li><b>${esc(num(tt.people))}</b><span>👤 ${esc(t('tm.m.st.people'))}</span></li>
          ${d.unit === 'hours'
    ? `<li><b>${esc(t('tm.m.h', { n: num(tt.hours, 1) }))}</b><span>${esc(t('tm.m.st.hours'))}</span></li>`
    : `<li><b>${esc(num(tt.workDays))}</b><span>📅 ${esc(t('tm.m.st.days'))}</span></li>`}
          <li><b>${esc(t('tm.m.h', { n: num(tt.activeHours, 1) }))}</b><span>${esc(t('tm.m.st.active'))}</span></li>
          <li><b>${esc(thb(tt.pay))}</b><span>${esc(t('tm.m.st.pay'))}</span></li>
          <li><b>${esc(usdS(tt.aiUsd))}</b><span>🤖 ${esc(t('tm.m.st.ai', { thb: thbS(tt.aiUsd * (d.usdRate || 33)) }))}</span></li>
          <li><b>${tt.waitAvg === null ? '—' : esc(t('tm.m.min', { n: num(tt.waitAvg) }))}</b><span>✋ ${esc(t('tm.m.st.wait'))}</span></li>
        </ul>`;
      // Люди: с действиями — по выбранной сортировке; без действий — одной строкой
      const sortBy = SORTS[mt.sort] || SORTS.actions;
      const rows = d.people.filter((p) => byActor(p.actor)).sort((a, z) => sortBy(z) - sortBy(a));
      const seen = new Set(rows.map((p) => p.actor));
      const idle = st.data.people.filter((x) => x.status === 'active' && !seen.has(actorOf(x))).map((x) => nameOf(x));
      const sorts = Object.keys(SORTS).map((s) => `<button type="button" class="chip" data-tm-msort="${s}" aria-pressed="${mt.sort === s}">${esc(t(`tm.m.s.${s}`))}</button>`).join('');
      const people = `<section class="card tm-mpeople">
          <h3>👤 ${esc(t('tm.k.person'))}</h3>
          <div class="chips"><span class="muted jr-small">${esc(t('tm.m.sort'))}</span>${sorts}</div>
          ${rows.length ? `<ul class="tm-mrows">${rows.map(personMetrics).join('')}</ul>` : `<p class="muted">${esc(t('tm.m.empty'))}</p>`}
          ${idle.length ? `<p class="muted jr-small">${esc(t('tm.m.idle', { names: idle.join(', ') }))}</p>` : ''}
        </section>`;
      // ИИ-агенты и ИИ-боты: работающие — с показателями; места без бота — одной строкой
      const aiSection = (type) => {
        const defs = st.data.ai.filter((x) => typeOf(x) === type);
        const built = defs.filter((x) => x.built && x.status !== 'vacant');
        const notYet = defs.filter((x) => !x.built || x.status === 'vacant').map((x) => nameOf(x));
        const rows = built.map((x) => { const m = d.ai.find((a) => a.actor === actorOf(x)); return m ? aiMetrics(m, x) : ''; }).join('');
        return `<section class="card tm-mai">
          <h3>${TYPE_ICON[type]} ${esc(t(`tm.k.${type}`))}</h3>
          ${rows ? `<ul class="tm-mrows">${rows}</ul>` : ''}
          ${notYet.length ? `<p class="muted jr-small">${esc(t('tm.m.notYet', { names: notYet.join(', ') }))}</p>` : ''}
        </section>`;
      };
      const ai = `${aiSection('agent')}${aiSection('bot')}`;
      // Наблюдатель только читает группы — в показателях его нет
      const scripts = st.data.ai.filter((x) => x.kind === 'script' && x.id !== 'observer').map((x) => {
        const m = d.script.find((s) => s.actor === actorOf(x)) || {};
        return `<li class="tm-mrow">
          <button type="button" class="tm-mrow__who${st.open === keyOf(x) ? ' is-open' : ''}" data-tm-open="${esc(keyOf(x))}">${face(x)}<b>${esc(nameOf(x))}</b>${x.status !== 'active' ? statusPill(x.status) : ''}</button>
          <dl class="tm-mgrid">${cnt(t('tm.m.holds'), m.holds)}${cnt(t('tm.m.releases'), m.releases)}${cnt(t('tm.m.blocks'), m.blocks)}</dl>
        </li>`;
      }).join('');
      const script = `<section class="card tm-mscript"><h3>⚙ ${esc(t('tm.k.script'))}</h3><ul class="tm-mrows">${scripts}</ul></section>`;
      const r = st.data.rules || { dayFrom: '10:00', dayTo: '19:00' };
      const note = t(d.unit === 'hours' ? 'tm.m.noteHours' : 'tm.m.note', { rate: num(d.usdRate, 1), day: `${r.dayFrom}–${r.dayTo}` });
      return `${head(stats)}${people}${ai}${script}<p class="muted jr-small tm-note">${esc(note)}</p>`;
    }

    function renderHeads() {
      const heads = st.data.ai.filter((x) => x.tier === 'head').map((x) => `<section class="card tm-headcard tm-dept--${esc(x.dept)}">
          <div class="tm-headcard__top">${face(x)}<div><h3>${esc(nameOf(x))}</h3><div class="muted jr-small">${deptIcon(x.dept)} ${esc(deptName(x.dept))}</div></div>${statusPill(x.status)}</div>
          <p>${esc(t(`tm.does.${x.id}`))}</p>
          <div>${modelBadge(x.model)}${x.built ? ` <span class="muted jr-small">${esc(usd(x.month?.usd))} ${esc(t('tm.perMonth'))}</span>` : ''}</div>
          <div class="tm-headcard__btns">
            <button type="button" class="btn btn--small" data-tm-open="${esc(keyOf(x))}">⚙ ${esc(t('tm.settings'))}</button>
            ${x.built ? `<button type="button" class="btn btn--small btn--primary" data-cn-ask="${esc(x.dept)}">💬 ${esc(t('tm.askInCouncil'))}</button>` : ''}
          </div>
        </section>`).join('');
      return `<p class="muted tm-note">${esc(t('tm.headsLead'))}</p><div class="tm-heads">${heads}</div>`;
    }

    function renderCouncil() {
      return council ? council.render() : `<p class="empty">${esc(t('app.loadFailed'))}</p>`;
    }

    // «⚙ Правила»: рабочий день и переработка — для «🚚 Логистики» (Диспетчер ⑥) и загрузки в «Показателях»
    function renderRules() {
      const r = st.data.rules || { dayFrom: '10:00', dayTo: '19:00', overtimeHours: 9, dayHours: 9 };
      const msg = st.msg && !st.open ? `<p class="md-status is-${st.msg.ok ? 'ok' : 'error'}" role="status">${esc(st.msg.text)}</p>` : '';
      return `<section class="card tm-rules">
        <h3>${esc(t('tm.v.rules'))}</h3>
        <p class="muted jr-small">${esc(t('tm.r.lead'))}</p>
        <form class="mk-form tm-rules__form" data-tm-rules>
          <div class="tm-rules__row">
            <label class="field"><span>${esc(t('tm.r.from'))}</span><input class="search" type="time" name="dayFrom" value="${esc(r.dayFrom)}" required></label>
            <label class="field"><span>${esc(t('tm.r.to'))}</span><input class="search" type="time" name="dayTo" value="${esc(r.dayTo)}" required></label>
            <label class="field"><span>${esc(t('tm.r.overtime'))}</span><input class="search" type="number" name="overtimeHours" min="1" max="16" step="0.5" inputmode="decimal" value="${esc(String(r.overtimeHours))}" required></label>
          </div>
          <ul class="tm-rules__how">
            <li>${esc(t('tm.r.howDay', { from: r.dayFrom, to: r.dayTo, h: num(r.dayHours, 1) }))}</li>
            <li>${esc(t('tm.r.howOver', { h: num(r.overtimeHours, 1) }))}</li>
            <li>${esc(t('tm.r.howOff', { from: r.dayFrom, to: r.dayTo }))}</li>
            <li>${esc(t('tm.r.howLoad'))}</li>
          </ul>
          ${msg}
          <button type="submit" class="btn btn--primary"${st.busy ? ' disabled' : ''}>💾 ${esc(t('tm.r.save'))}</button>
        </form>
      </section>`;
    }

    /* ----------------------------------------------------------- Карточка */

    function renderCard() {
      const x = st.open ? find(st.open) : null;
      if (!x) return '';
      const msg = st.msg ? `<p class="md-status is-${st.msg.ok ? 'ok' : 'error'}" role="status">${esc(st.msg.text)}</p>` : '';
      const sub = x.kind === 'person' ? `${esc(roleText(x))} · ${esc(deptName(x.dept))}` : `${deptIcon(x.dept)} ${esc(deptName(x.dept))}`;
      return `<section class="card tm-card" data-tm-card aria-label="${esc(nameOf(x))}">
        <div class="tm-card__top">${face(x)}
          <div class="tm-card__title"><h3>${esc(nameOf(x))}</h3><div class="muted jr-small">${sub}</div><div class="tm-card__badges">${typeBadge(typeOf(x))}${statusPill(x.status)}</div></div>
          <button type="button" class="icon-btn icon-btn--plain" data-tm-close aria-label="${esc(t('tm.close'))}">×</button></div>
        ${x.kind !== 'person' ? `<p>${esc(t(`tm.does.${x.id}`))}</p>` : ''}
        ${renderStatus(x)}
        ${x.kind === 'ai' ? renderAi(x) : ''}
        ${x.kind === 'script' ? renderScript(x) : ''}
        ${job && x.kind !== 'person' && x.status !== 'vacant' ? job.render(x) : ''}
        ${ctx.panels ? ctx.panels.render(x) : ''}
        ${x.kind === 'person' ? `<p class="muted jr-small">${esc(t(x.connected ? 'tm.personNote' : 'tm.notConnected'))}</p><button type="button" class="btn btn--small" data-goto="access">🔐 ${esc(t('tm.toAccess'))}</button>` : ''}
        ${x.status !== 'vacant' && x.id !== 'observer' ? renderRecent(x) : ''}
        ${msg}
      </section>`;
    }

    function renderStatus(x) {
      if (x.status === 'vacant') {
        return `<p class="tm-vacant">＋ ${esc(t('tm.vacantText', { step: x.tier === 'head' ? 5 : 4 }))}</p>`;
      }
      let lock = '';
      if (x.locked) lock = t('tm.lockObserver');
      else if (x.main) lock = t('tm.lockMain');
      else if (x.me) lock = t('tm.lockSelf');
      else if (x.adminLock) lock = t('tm.lockAdmin');
      const btns = ['active', 'paused', 'fired'].map((s) => `<button type="button" class="btn btn--small tm-sbtn tm-sbtn--${s}" data-tm-status="${s}" aria-pressed="${x.status === s}"${lock || st.busy ? ' disabled' : ''}>${STATUS_ICON[s]} ${esc(t(`tm.set.${s}`))}</button>`).join('');
      const hint = x.kind === 'person' ? t('tm.statusPerson') : x.kind === 'script' ? t('tm.statusScript') : t('tm.statusAi');
      return `<div class="mk-label">${esc(t('tm.status'))}</div>
        <div class="tm-sbtns">${btns}</div>
        <p class="muted jr-small">${esc(lock || hint)}</p>`;
    }

    function renderAi(x) {
      const models = (st.data.models || []).map((m) => `<option value="${esc(m.id)}"${x.model === m.id ? ' selected' : ''}>${esc(t(`tm.model.${modelShort(m.id)}`))}</option>`).join('');
      const depths = (x.depths || []).map((d) => `<option value="${esc(d)}"${x.depth === d ? ' selected' : ''}>${esc(t(`tm.depth.${d || (x.id === 'analyst' ? 'asAnalyst' : 'as')}`))}</option>`).join('');
      const spent = x.built ? `<ul class="tm-spent">
          <li><span>${esc(t('tm.today'))}</span><b>${esc(usd(x.today?.usd))}</b><span class="muted jr-small">${esc(t('tm.requests', { n: x.today?.requests || 0 }))}</span></li>
          <li><span>${esc(t('tm.month'))}</span><b>${esc(usd(x.month?.usd))}${x.budgetUsd ? ` ${esc(t('tm.of'))} ${esc(usd(x.budgetUsd))}` : ''}</b><span class="muted jr-small">${esc(t('tm.requests', { n: x.month?.requests || 0 }))}</span></li>
        </ul>${x.ready === false && x.status === 'active' ? `<p class="error jr-small">⚠️ ${esc(t(`tm.reason.${x.reason}`) !== `tm.reason.${x.reason}` ? t(`tm.reason.${x.reason}`) : t('tm.reason.other'))}</p>` : ''}` : '';
      // Без черновика: поля сохраняются сразу, а черновик после сохранения вернул бы старый ввод
      return `<form class="mk-form tm-ai" data-tm-ai="${esc(x.id)}" data-nodraft>
          <label class="field"><span>${esc(t('tm.model'))}</span><select class="search" name="model">${models}</select></label>
          <p class="muted jr-small">${esc(t('tm.modelHint'))}</p>
          <label class="field"><span>${esc(t('tm.depth'))}</span><select class="search" name="depth">${depths}</select></label>
          ${(x.depths || []).includes('xhigh') ? `<p class="muted jr-small">${esc(t('tm.depthAgentHint'))}</p>` : ''}
          <label class="field"><span>${esc(t('tm.budget'))}</span><input class="search" name="budgetUsd" inputmode="decimal" value="${esc(x.budgetUsd ?? 0)}"></label>
          <p class="muted jr-small">${esc(t('tm.budgetHint'))}</p>
          ${x.stepsList ? `<label class="field"><span>${esc(t('tm.steps'))}</span><select class="search" name="steps">${x.stepsList.map((n) => `<option value="${n}"${x.steps === n ? ' selected' : ''}>${n}</option>`).join('')}</select></label>` : ''}
          ${x.photos ? photoLimitsBlock(x.photos) : ''}
          <p class="muted jr-small">🔑 ${esc(t(x.ownKey ? 'tm.keyOwn' : 'tm.keyShared'))}${x.keyName && !x.ownKey ? ` ${esc(t('tm.keyOptional'))} <code>${esc(x.keyName)}</code>` : ''}</p>
          <button type="submit" class="btn btn--primary btn--small"${st.busy ? ' disabled' : ''}>${esc(t('tm.save'))}</button>
        </form>${spent}`;
    }

    /** Аналитик ⑦: фото рабочей группы — сколько в день разобрать и прочитать, сделано сегодня, старые фото за год */
    function photoLimitsBlock(p) {
      const lim = (name, key) => `<label class="field"><span>${esc(t(`tm.ph.${key}`))} · ${esc(t('tm.ph.today', { n: p.today?.[key] || 0 }))}</span><input class="search" name="${name}" inputmode="numeric" value="${esc(p.limits?.[key] ?? '')}"></label>`;
      const b = p.backfill || {};
      const back = b.finished ? t('tm.ph.backDone') : t('tm.ph.backLeft', { left: b.left || 0, total: b.total || 0 });
      return `<div class="mk-label">📷 ${esc(t('tm.ph.title'))}</div>
        <p class="muted jr-small">${esc(t('tm.ph.lead'))}</p>
        ${lim('photoSort', 'sort')}${lim('photoRead', 'read')}${lim('photoBack', 'back')}
        <p class="muted jr-small">${esc(back)} · ${esc(t('tm.ph.usd', { usd: usd(p.usdToday || 0) }))}</p>`;
    }

    function renderScript(x) {
      if (x.id === 'observer') return observerAccuracy(x);
      return `<ul class="tm-spent">
          <li><span>${esc(t('tm.holdsMonth'))}</span><b>${x.month?.holds || 0}</b></li>
          <li><span>${esc(t('tm.releasesMonth'))}</span><b>${x.month?.releases || 0}</b></li>
        </ul>
        <p class="muted jr-small">${esc(t('tm.scriptNote'))}</p>`;
    }

    /** Наблюдатель: точность записей за сегодня и 7 дней (проверяет Аналитик ⑦ в 11, 14, 17 и 20 часов) */
    function observerAccuracy(x) {
      const a = x.accuracy;
      const note = `<p class="muted jr-small">${esc(t('tm.scriptNote'))}</p>`;
      if (!a) return note;
      const pct = (s) => (s.pct === null || s.pct === undefined ? '—' : `${s.pct}%`);
      // «верно N, исправил Аналитик M, не понял K → разобрал Аналитик L» (+ «ждут ответа», если есть)
      const row = (label, s) => `<li><span>${esc(label)}</span><b>${esc(pct(s))}</b><span class="muted jr-small">${esc(t('tm.obsAccLine', { checked: s.checked, ok: s.ok, wrong: s.wrong || 0, missed: s.missed || 0, parsed: (s.parsed || 0) + (s.author || 0) }))}${s.asked ? ` · ${esc(t('tm.obsAsked', { n: s.asked }))}` : ''}</span></li>`;
      const judged = a.week.ok + a.week.wrong + (a.week.missed || 0);
      const low = a.week.pct !== null && judged >= 10 && a.week.pct < a.low;
      const last = /^\d{4}-\d{2}-\d{2}T\d+$/.test(String(a.last || '')) ? `${a.last.slice(8, 10)}.${a.last.slice(5, 7)} ${a.last.slice(11)}:00` : '';
      return `<div class="mk-label">🎯 ${esc(t('tm.obsAcc'))}</div>
        <ul class="tm-spent">${row(t('tm.today'), a.today)}${row(t('tm.obsWeek'), a.week)}</ul>
        ${low ? `<p class="error jr-small">⚠️ ${esc(t('tm.obsLow', { pct: a.week.pct, low: a.low }))}</p>` : ''}
        <p class="muted jr-small">${esc(t('tm.obsAccHint'))}${last ? ` ${esc(t('tm.obsLast', { at: last }))}` : ''}</p>
        ${note}`;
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
      if (ctx.panels?.onClick(event)) return true;
      if (st.open && job?.onClick(event)) return true;
      // «💬 Спросить в Совете» с карточки ИИ-агента — открыть Совет и разговор с ним
      const cnAsk = el.closest('[data-cn-ask]');
      if (cnAsk && council && st.view !== 'council') {
        setView('council');
        council.load();
        council.openChat(cnAsk.dataset.cnAsk);
        return true;
      }
      if (st.view === 'council' && council?.onClick(event)) return true;
      if (st.view === 'motivation' && motivation?.onClick(event)) return true;
      const v = el.closest('[data-tm-view]');
      if (v) {
        st.view = v.dataset.tmView;
        st.msg = null;
        try { localStorage.setItem(VIEW_KEY, st.view); } catch { /* приватный режим — не запомним */ }
        ctx.rerender();
        if (st.view === 'journal') loadJournal();
        if (st.view === 'metrics') loadMetrics();
        if (st.view === 'council') council?.load();
        if (st.view === 'motivation') motivation?.load();
        return true;
      }
      const mp = el.closest('[data-tm-mperiod]');
      if (mp) { st.mt.period = mp.dataset.tmMperiod; loadMetrics(); return true; }
      const mu = el.closest('[data-tm-munit]');
      if (mu) { setUnit(mu.dataset.tmMunit); return true; }
      const ms = el.closest('[data-tm-msort]');
      if (ms) { st.mt.sort = ms.dataset.tmMsort; ctx.rerender(); return true; }
      const per = el.closest('[data-tm-period]');
      if (per) { st.jr.period = per.dataset.tmPeriod; loadJournal(); return true; }
      const jk = el.closest('[data-tm-jkind]');
      if (jk) { st.jr.kind = jk.dataset.tmJkind; if (st.jr.who && !st.jr.who.startsWith({ person: 'p:', ai: 'ai:', script: 'script:' }[st.jr.kind] || '')) st.jr.who = ''; loadJournal(); return true; }
      const aj = el.closest('[data-tm-alljournal]');
      if (aj) {
        st.jr.who = aj.dataset.tmAlljournal;
        st.jr.kind = 'all';
        st.open = null;
        st.view = 'journal';
        try { localStorage.setItem(VIEW_KEY, st.view); } catch { /* приватный режим — не запомним */ }
        loadJournal();
        ctx.rerender();
        requestAnimationFrame(() => document.querySelector('.tm-journal')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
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
        if (st.open) {
          const x = find(st.open);
          if (x && x.status !== 'vacant') { loadRecent(actorOf(x)); job?.prepare(x); }
          if (ctx.panels) ctx.panels.prepare(x);
        }
        if (st.open) requestAnimationFrame(() => document.querySelector('[data-tm-card]')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
        return true;
      }
      return false;
    }

    function onSubmit(event) {
      if (ctx.panels?.onSubmit(event)) return true;
      if (job?.onSubmit(event)) return true;
      if (st.view === 'council' && council?.onSubmit(event)) return true;
      const rules = event.target.closest('[data-tm-rules]');
      if (rules) {
        event.preventDefault();
        const f = new FormData(rules);
        call('/team/rules', { dayFrom: f.get('dayFrom'), dayTo: f.get('dayTo'), overtimeHours: f.get('overtimeHours') }, t('tm.saved'));
        return true;
      }
      const form = event.target.closest('[data-tm-ai]');
      if (!form) return false;
      event.preventDefault();
      const f = new FormData(form);
      const body = { id: form.dataset.tmAi, model: f.get('model'), depth: f.get('depth'), budgetUsd: f.get('budgetUsd') };
      if (f.has('steps')) body.steps = Number(f.get('steps'));
      for (const k of ['photoSort', 'photoRead', 'photoBack']) if (f.has(k)) body[k] = Number(f.get(k));
      call('/team/ai', body, t('tm.saved'));
      return true;
    }

    function onChange(event) {
      if (job?.onChange(event)) return true;
      if (st.view === 'motivation' && motivation?.onChange(event)) return true;
      const sel = event.target.closest('[data-tm-who]');
      if (!sel) return false;
      st.jr.who = sel.value;
      if (st.jr.who) st.jr.kind = 'all';
      loadJournal();
      return true;
    }

    const onInput = (event) => Boolean(job?.onInput(event) || (st.view === 'council' && council?.onInput(event))
      || (st.view === 'motivation' && motivation?.onInput(event)));

    // Пока открыта карточка, идёт сохранение, открыт список «Кто» или идёт разговор в «Совете» —
    // фоновое обновление экран не перерисовывает
    const canRefresh = () => !st.busy && !st.open && !document.activeElement?.matches?.('[data-tm-who]')
      && !(st.view === 'council' && council && !council.canRefresh())
      && !(st.view === 'motivation' && motivation && !motivation.canRefresh());

    // Открыть раздел снаружи (из «🚚 Логистики» — «⚙ Правила»)
    function setView(view) {
      if (!VIEWS.includes(view)) return;
      st.view = view;
      st.open = null;
      st.msg = null;
      try { localStorage.setItem(VIEW_KEY, view); } catch { /* приватный режим — не запомним */ }
    }

    // Из «Игры»: нажали на робота — «Открыть в Персонале» (его карточка) или «Спросить в Совете» (разговор с ИИ-агентом)
    function openMember(key) {
      setView('staff');
      st.open = key;
      st.pendingOpen = key;
    }
    function askCouncil(dept) {
      setView('council');
      if (council) council.openChat(dept);
    }

    return { load, render, onClick, onSubmit, onChange, onInput, canRefresh, setView, openMember, askCouncil };
  }

  window.STAFF_TEAM = { create };
})();
