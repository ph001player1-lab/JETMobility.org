/*
 * «Без заявки» — раздел внутри вкладки «💬 Переписки» (раньше отдельная вкладка «Диалоги»;
 * раздел доступа «Диалоги», по умолчанию — владелец и админ): разговоры клиентов с ботами
 * за период — кто дошёл до заявки, а кто ушёл и почему.
 * Воронка: начали → назвали тип и даты → бот показал варианты → выбрали модель → заявка.
 * Причина по каждому диалогу — из вечернего разбора ИИ или по кнопке «Разобрать сейчас».
 * Строка раскрывается: вердикт ИИ сверху, шаги, переписка (только чтение), «Открыть переписку»
 * для ответа (у кого есть «Боты»), решения охранника (владелец и админ).
 * Имена и телефоны — только с «Клиентами». Тексты — i18n (dg.*).
 */
(function () {
  'use strict';

  const PERIODS = ['today', '7d', '30d', 'custom'];
  // site — бронь с сайта: нажали «Отправить в WhatsApp / Telegram», но так и не отправили
  const FILTERS = ['left', 'request', 'talking', 'skip', 'other', 'guard', 'site', 'all'];
  const STEP_KEYS = ['start', 'dates', 'options', 'model', 'request'];
  const CH_ICON = { get whatsapp() { return window.ChLogo.wa(15); }, get telegram() { return window.ChLogo.tg(15); } };
  const PERIOD_KEY = 'jr_dialogs_period';

  function create(ctx) {
    const { api, t, esc } = ctx;
    const saved = (() => { try { return localStorage.getItem(PERIOD_KEY); } catch { return null; } })();
    const st = {
      period: PERIODS.includes(saved) && saved !== 'custom' ? saved : 'today',
      from: '', to: '',
      filter: 'left', channel: '',
      data: null, failed: null, loading: false,
      open: null, chat: null, chatFailed: null,
      analyzing: false, msg: null, guardBusy: false
    };

    /* ------------------------------------------------------------ Данные */

    const query = () => {
      const p = new URLSearchParams({ period: st.period });
      if (st.period === 'custom') { p.set('from', st.from); p.set('to', st.to); }
      return p.toString();
    };

    async function load() {
      if (st.period === 'custom' && (!st.from || !st.to)) { ctx.rerender(); return; }
      st.loading = true;
      try {
        st.data = await api(`/dialogs?${query()}`);
        st.failed = null;
      } catch (err) {
        st.failed = err.code === 'bad_period' ? t('dg.badPeriod') : t('app.loadFailed');
      }
      st.loading = false;
      ctx.rerender();
      if (st.open) loadChat(st.open, true);
    }

    async function loadChat(key, quiet = false) {
      if (!quiet) { st.chat = null; st.chatFailed = null; ctx.rerender(); }
      try {
        const r = await api(`/dialogs/chat?key=${encodeURIComponent(key)}`);
        if (st.open === key) st.chat = r.chat;
      } catch {
        if (st.open === key) st.chatFailed = t('app.loadFailed');
      }
      ctx.rerender();
    }

    async function analyze() {
      if (st.analyzing) return;
      st.analyzing = true;
      st.msg = null;
      ctx.rerender();
      try {
        const body = { period: st.period, ...(st.period === 'custom' ? { from: st.from, to: st.to } : {}) };
        const r = await api('/dialogs/analyze', { body });
        st.data = r.view;
        st.msg = { ok: true, text: r.analyzed ? t('dg.analyzedOk', { n: r.analyzed, usd: (r.usd || 0).toFixed(2) }) + (r.left ? ` ${t('dg.analyzedLeft', { n: r.left })}` : '') : t('dg.analyzedNone') };
        if (st.open) loadChat(st.open, true);
      } catch (err) {
        st.msg = { ok: false, text: t(`dg.err.${err.code}`) !== `dg.err.${err.code}` ? t(`dg.err.${err.code}`) : t('dg.err.failed') };
      }
      st.analyzing = false;
      ctx.rerender();
    }

    async function decideGuard(key, action) {
      if (st.guardBusy) return;
      const ask = action === 'forever' ? t('bt.g.blockAskForever') : t('bt.g.blockAsk', { period: t(`bt.g.${action}`) });
      if (action !== 'release' && !window.confirm(ask)) return;
      st.guardBusy = true;
      ctx.rerender();
      try {
        const r = await api('/bots/guard/decide', { body: { key, action } });
        ctx.attentionChanged();
        await load();
        st.msg = { ok: true, text: t(action === 'release' ? `bt.g.released.${r.after || 'none'}` : 'bt.g.blockedOk') };
      } catch {
        st.msg = { ok: false, text: t('bt.failed') };
      }
      st.guardBusy = false;
      ctx.rerender();
    }

    /* ------------------------------------------------------------ Экран */

    const when = (iso) => (iso ? ctx.dateTime(iso) : '');
    const pct = (n, all) => (all ? Math.round((n / all) * 100) : 0);

    function render() {
      return `<div class="dg">${renderHead()}${st.failed ? `<p class="empty">${esc(st.failed)}</p>` : !st.data ? `<p class="empty">${esc(t('app.loading'))}</p>` : `${renderFunnel()}${renderWhy()}${renderList()}`}</div>`;
    }

    function renderHead() {
      const chips = PERIODS.map((p) => `<button type="button" class="chip" data-dg-period="${p}" aria-pressed="${st.period === p}">${esc(t(`dg.p.${p}`))}</button>`).join('');
      const custom = st.period === 'custom' ? `<form class="dg-dates" data-dg-dates>
          <label class="field"><span>${esc(t('dg.from'))}</span><input class="search" type="date" name="from" value="${esc(st.from)}" required></label>
          <label class="field"><span>${esc(t('dg.to'))}</span><input class="search" type="date" name="to" value="${esc(st.to)}" required></label>
          <button type="submit" class="btn btn--small btn--primary">${esc(t('dg.show'))}</button>
        </form>` : '';
      const shown = st.data?.period ? `<span class="muted jr-small">${esc(st.data.period.from === st.data.period.to ? ctx.shortDate(st.data.period.from) : `${ctx.shortDate(st.data.period.from)} – ${ctx.shortDate(st.data.period.to)}`)}</span>` : '';
      return `<section class="card dg-head">
        <h3>📊 ${esc(t('dg.title'))}</h3>
        <p class="muted">${esc(t('dg.lead'))}</p>
        <div class="chips">${chips}</div>${custom}
        <div class="dg-head__shown">${shown}${st.loading ? ` <span class="muted jr-small">${esc(t('app.loading'))}</span>` : ''}</div>
      </section>`;
    }

    function renderFunnel() {
      const f = st.data.funnel || [0, 0, 0, 0, 0];
      const rows = STEP_KEYS.map((k, i) => `<li class="dg-step">
          <div class="dg-step__top"><span>${esc(t(`dg.step.${k}`))}</span><b>${f[i]}</b>${i ? `<span class="muted jr-small">${pct(f[i], f[0])}%</span>` : ''}</div>
          <div class="dg-bar"><div class="dg-bar__fill${i === 4 ? ' is-done' : ''}" style="width:${f[0] ? Math.max(2, pct(f[i], f[0])) : 0}%"></div></div>
        </li>`).join('');
      return `<section class="card dg-funnel"><h3>${esc(t('dg.funnel'))}</h3>
        ${f[0] ? `<ol class="dg-steps">${rows}</ol>` : `<p class="muted">${esc(t('dg.none'))}</p>`}
        <p class="muted jr-small">${esc(t('dg.funnelTip'))}</p>
      </section>`;
    }

    function renderWhy() {
      const d = st.data;
      const max = Math.max(1, ...d.causes.map((c) => c.n));
      const causes = d.causes.length ? `<ul class="dg-causes">${d.causes.map((c) => `<li>
          <div class="dg-step__top"><span>${esc(t(`dg.c.${c.cause}`))}</span><b>${c.n}</b></div>
          <div class="dg-bar"><div class="dg-bar__fill is-why" style="width:${pct(c.n, max)}%"></div></div></li>`).join('')}</ul>`
        : `<p class="muted">${esc(t(d.counts.left ? 'dg.noCauses' : 'dg.noLeft'))}</p>`;
      const btn = d.unanalyzed
        ? `<button type="button" class="btn btn--small btn--primary" data-dg-analyze${st.analyzing ? ' disabled' : ''}>🔎 ${esc(st.analyzing ? t('dg.analyzing') : t('dg.analyze', { n: Math.min(d.unanalyzed, d.analyzeMax) }))}</button>`
        : `<span class="muted jr-small">✅ ${esc(t('dg.allAnalyzed'))}</span>`;
      const msg = st.msg ? `<p class="md-status is-${st.msg.ok ? 'ok' : 'error'}" role="status">${esc(st.msg.text)}</p>` : '';
      return `<section class="card dg-why"><h3>${esc(t('dg.why'))}</h3>
        ${causes}
        <p class="jr-small">${d.botErrors ? `⚠️ ${esc(t('dg.botErrors', { n: d.botErrors }))}` : `<span class="muted">${esc(t('dg.noBotErrors'))}</span>`}</p>
        <div class="dc-actions">${btn}</div>${msg}
        <p class="muted jr-small">${esc(t('dg.analyzeTip'))}</p>
      </section>`;
    }

    const matches = (r) => (st.filter === 'all' ? true : st.filter === 'guard' ? Boolean(r.guard) : r.status === st.filter) && (!st.channel || r.channel === st.channel);

    function renderList() {
      const d = st.data;
      const chips = FILTERS.map((f) => {
        const n = f === 'all' ? d.rows.length : d.counts[f] || 0;
        return `<button type="button" class="chip" data-dg-filter="${f}" aria-pressed="${st.filter === f}">${esc(t(`dg.f.${f}`))} · ${n}</button>`;
      }).join('');
      const channels = [...new Set(d.rows.map((r) => r.channel))];
      const select = channels.length > 1 ? `<label class="field dg-channel">
          <select class="search" data-dg-channel aria-label="${esc(t('dg.channel'))}"><option value="">${esc(t('dg.allChannels'))}</option>${channels.map((c) => `<option value="${esc(c)}"${st.channel === c ? ' selected' : ''}>${esc(t(`dg.ch.${c}`) !== `dg.ch.${c}` ? t(`dg.ch.${c}`) : c)}</option>`).join('')}</select></label>` : '';
      const rows = d.rows.filter(matches);
      const body = st.filter === 'site'
        ? (d.site || []).length ? `<p class="muted jr-small">${esc(t('dg.siteHint'))}</p><ul class="dg-rows">${d.site.map(renderSite).join('')}</ul>` : `<p class="muted">${esc(t('dg.siteNone'))}</p>`
        : rows.length ? `<ul class="dg-rows">${rows.map(renderRow).join('')}</ul>` : `<p class="muted">${esc(t('dg.emptyFilter'))}</p>`;
      return `<section class="card dg-list"><h3>${esc(t('dg.list'))}</h3>
        <div class="chips">${chips}</div>${st.filter === 'site' ? '' : select}
        ${body}
        ${d.contacts ? '' : `<p class="muted jr-small">🔒 ${esc(t('dg.noContacts'))}</p>`}
      </section>`;
    }

    /** Неотправленная бронь с сайта: что выбрали, через какой мессенджер собирались отправить, код */
    function renderSite(x) {
      const what = x.kind === 'question' ? t('dg.siteQuestion') : [x.model, x.from && x.to ? `${ctx.shortDate(x.from)}–${ctx.shortDate(x.to)}` : ''].filter(Boolean).join(' · ');
      return `<li class="dg-row"><div class="dg-row__btn">
          <span class="dg-row__top"><b>${x.via === 'tg' ? `${window.ChLogo.tg(15)} Telegram` : `${window.ChLogo.wa(15)} WhatsApp`}</b> <span class="pill">JM-${esc(x.code)}</span>${x.lang ? `<span class="pill">${esc(x.lang.toUpperCase())}</span>` : ''}
            <span class="dg-row__time muted">${esc(when(x.at))}</span></span>
          <span class="dg-row__step">${esc(what || '—')}${x.combo ? ` · 🔀 ${esc(t('rq.combo'))}` : ''}${x.estimateThb ? ` · ≈ ${esc(new Intl.NumberFormat('en-US').format(x.estimateThb))} ฿` : ''}${x.delivery ? ` · 🚚 ${esc(t('dg.siteDelivery'))}` : ''}</span>
          ${x.stay ? `<span class="dg-row__why">📍 ${esc(x.stay)}</span>` : ''}
        </div></li>`;
    }

    function stepText(r) {
      if (r.stage >= 4) {
        const ids = r.requests.map((x) => `#${x.id}`).join(', ');
        return `✅ ${t('dg.gotRequest')}${ids ? ` ${ids}` : ''}`;
      }
      if (r.status === 'skip') return r.skip.kind === 'had' ? `${t('dg.had')} ${r.skip.ids.map((id) => `#${id}`).join(', ')}` : t('dg.empty');
      return `${t('dg.stopped')}: ${t(`dg.step.${STEP_KEYS[r.stage]}`)}`;
    }

    function verdictLine(v) {
      if (!v) return `<span class="muted">${esc(t('dg.notAnalyzed'))}</span>`;
      const tag = v.outcome === 'left' && v.cause ? `<span class="pill pill--rent">${esc(t(`dg.c.${v.cause}`))}</span> ` : '';
      return `${tag}${esc(v.reason || t(`dg.o.${v.outcome}`))}${v.stale ? ` <span class="muted">· ${esc(t('dg.stale'))}</span>` : ''}`;
    }

    function renderRow(r) {
      const open = st.open === r.key;
      const who = r.name || r.phone || t('dg.client');
      return `<li class="dg-row${open ? ' is-open' : ''}${r.guard ? ' is-guard' : ''}">
        <button type="button" class="dg-row__btn" data-dg-open="${esc(r.key)}" aria-expanded="${open}">
          <span class="dg-row__top"><b>${CH_ICON[r.channel] || '💬'} ${esc(who)}</b>${r.name && r.phone ? ` <span class="muted">${esc(r.phone)}</span>` : ''}
            ${r.lang ? `<span class="pill">${esc(r.lang.toUpperCase())}</span>` : ''}${r.newClient ? `<span class="pill pill--free">${esc(t('dg.new'))}</span>` : ''}
            <span class="dg-row__time muted">${esc(when(r.lastAt))} · 💬 ${r.messages}</span></span>
          <span class="dg-row__step">${esc(stepText(r))}${r.guard ? ` · 🛡 ${esc(t(r.guard.state === 'blocked' ? 'dg.guardBlocked' : 'dg.guardHeld'))}` : ''}</span>
          ${r.status === 'request' ? '' : `<span class="dg-row__why">${verdictLine(r.verdict)}</span>`}
          ${r.verdict?.botError ? `<span class="dg-row__err">⚠️ ${esc(r.verdict.botError)}</span>` : ''}
        </button>
        ${open ? renderOpen(r) : ''}
      </li>`;
    }

    function renderOpen(r) {
      if (st.chatFailed) return `<div class="dg-open"><p class="md-status is-error">${esc(st.chatFailed)}</p></div>`;
      const c = st.chat && st.chat.key === r.key ? st.chat : null;
      if (!c) return `<div class="dg-open"><p class="muted">${esc(t('app.loading'))}</p></div>`;
      const v = c.verdict;
      const verdict = v ? `<div class="dg-verdict">
          <div><b>🤖 ${esc(t(`dg.o.${v.outcome}`))}</b>${v.outcome === 'left' && v.cause ? ` · ${esc(t(`dg.c.${v.cause}`))}` : ''}</div>
          ${v.reason ? `<div>${esc(v.reason)}</div>` : ''}
          ${v.botError ? `<div class="dg-row__err">⚠️ ${esc(t('dg.botError'))}: ${esc(v.botError)}</div>` : ''}
          <div class="muted jr-small">${esc(t(`dg.src.${v.source}`) !== `dg.src.${v.source}` ? t(`dg.src.${v.source}`) : '')} ${esc(when(v.at))}${v.stale ? ` · ${esc(t('dg.staleLong'))}` : ''}</div>
        </div>` : `<div class="dg-verdict muted">${esc(t('dg.notAnalyzedLong'))}</div>`;
      const stages = c.stages.length ? `<p class="jr-small">👣 ${c.stages.map((s) => `${esc(t(`dg.step.${s.stage}`))} <span class="muted">${esc(when(s.at))}</span>`).join(' → ')}</p>` : '';
      const guard = c.guard ? `<div class="bt-guard-line bt-guard-line--${esc(c.guard.state)}"><div>🛡 ${esc(t(c.guard.state === 'blocked' ? 'dg.guardBlocked' : 'dg.guardHeld'))} · ${esc(t(`bt.g.r.${c.guard.reason}`) !== `bt.g.r.${c.guard.reason}` ? t(`bt.g.r.${c.guard.reason}`) : c.guard.reason)}</div>
          ${ctx.isBoss() ? `<div class="dc-actions"><button type="button" class="btn btn--small btn--primary" data-dg-guard="release" data-key="${esc(c.key)}"${st.guardBusy ? ' disabled' : ''}>✅ ${esc(t(c.guard.state === 'blocked' ? 'bt.g.unblock' : 'bt.g.release'))}</button>
            ${c.guard.state === 'blocked' ? '' : ['day', 'week', 'month', 'forever'].map((a) => `<button type="button" class="btn btn--small btn--danger" data-dg-guard="${a}" data-key="${esc(c.key)}"${st.guardBusy ? ' disabled' : ''}>⛔ ${esc(t(`bt.g.${a}`))}</button>`).join('')}</div>` : ''}
        </div>` : '';
      const msgs = c.messages.length ? c.messages.map((m) => `<div class="bt-msg bt-msg--${esc(m.who)}">
          <div class="bt-msg__meta">${esc(t(`bt.who.${m.who}`))}${m.by ? ` · ${esc(m.by)}` : ''} · ${esc(when(m.at))}</div>
          <div class="bt-msg__text">${m.deleted ? `<s>${esc(m.text)}</s>` : esc(m.text).replace(/\n/g, '<br>')}${m.media ? `${m.text ? '<br>' : ''}<span class="muted">📎 ${esc(t(`bt.media.${m.media}`) !== `bt.media.${m.media}` ? t(`bt.media.${m.media}`) : m.media)}</span>` : ''}</div>
        </div>`).join('') : `<p class="muted">${esc(t('dg.noMessages'))}</p>`;
      const reply = ctx.canChat() ? `<div class="dc-actions"><button type="button" class="btn btn--small" data-dg-chat="${esc(c.key)}">🗨 ${esc(t('dg.openChat'))}</button></div>` : '';
      return `<div class="dg-open">${verdict}${guard}${stages}${reply}<div class="bt-msgs dg-msgs">${msgs}</div></div>`;
    }

    /* ------------------------------------------------------------ События */

    function setPeriod(p) {
      st.period = p;
      st.open = null;
      try { if (p !== 'custom') localStorage.setItem(PERIOD_KEY, p); } catch { /* хранилище недоступно */ }
      if (p === 'custom') {
        // Свои даты: по умолчанию — последние 7 дней (можно поменять)
        if (!st.from || !st.to) {
          st.to = st.data?.period?.to || new Date().toISOString().slice(0, 10);
          const d = new Date(`${st.to}T00:00:00Z`);
          d.setUTCDate(d.getUTCDate() - 6);
          st.from = d.toISOString().slice(0, 10);
        }
      }
      st.msg = null;
      load();
    }

    function onClick(event) {
      const el = event.target;
      const p = el.closest('[data-dg-period]');
      if (p) { setPeriod(p.dataset.dgPeriod); return true; }
      const f = el.closest('[data-dg-filter]');
      if (f) { st.filter = f.dataset.dgFilter; ctx.rerender(); return true; }
      if (el.closest('[data-dg-analyze]')) { analyze(); return true; }
      const g = el.closest('[data-dg-guard]');
      if (g) { decideGuard(g.dataset.key, g.dataset.dgGuard); return true; }
      const c = el.closest('[data-dg-chat]');
      if (c) { ctx.openChat(c.dataset.dgChat); return true; }
      const o = el.closest('[data-dg-open]');
      if (o) {
        const key = o.dataset.dgOpen;
        if (st.open === key) { st.open = null; st.chat = null; ctx.rerender(); } else { st.open = key; loadChat(key); }
        return true;
      }
      return false;
    }

    function onChange(event) {
      const sel = event.target.closest('[data-dg-channel]');
      if (!sel) return false;
      st.channel = sel.value;
      ctx.rerender();
      return true;
    }

    function onSubmit(event) {
      const form = event.target.closest('[data-dg-dates]');
      if (!form) return false;
      event.preventDefault();
      st.from = form.elements.from.value;
      st.to = form.elements.to.value;
      st.open = null;
      load();
      return true;
    }

    // Пока раскрыт диалог или идёт разбор — фоновое обновление экран не перерисовывает
    const canRefresh = () => !st.analyzing && !st.open;

    return { load, render, onClick, onChange, onSubmit, canRefresh };
  }

  window.STAFF_DIALOGS = { create };
})();
