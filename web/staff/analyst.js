/* Вкладка «🔎 Аналитик» — ИИ-бот ⑦ (владелец и админ).
 *
 * Сверяет портал, рабочую группу и Автопрокат. Уверен — делает сам и пишет в журнал с «Отменить»;
 * не уверен — спрашивает здесь (кнопки ответа). Первый запуск — пробный: план, который владелец
 * или админ «Применяет». Ещё: вопросы в рабочей группе, точность правил, чего не хватает в карточках.
 * Сервер: server/src/analyst.js (GET /api/staff/analyst и POST …/apply, undo, decide, settings, run).
 */
(function () {
  'use strict';

  const FIELD_ICON = { vin: '🔢', mileage: '🛞', year: '📅', color: '🎨', taxUntil: '🧾', cascoUntil: '🛡', serviceDate: '🔧' };
  const KIND_ICON = { link: '🔗', status: '✅', field: '✍️', merge: '🧩' };
  const Q_ICON = { queued: '🕒', asked: '❓', answered: '✅', unclear: '🤔', expired: '⌛', escalated: '📨' };

  function create(ctx) {
    const { api, t, esc } = ctx;
    const st = { data: null, loading: false, failed: false, busy: '', msg: null, open: new Set(), journalAll: false };

    async function load() {
      st.loading = true;
      try {
        st.data = await api('/analyst');
        st.failed = false;
      } catch {
        st.failed = true;
      }
      st.loading = false;
      ctx.rerender();
    }

    /* ---------------------------------------------------------- Помощники */

    const tOr = (key, fallback, vars) => { const v = t(key, vars); return v === key ? fallback : v; };
    const num = (n) => Number(n || 0).toLocaleString(ctx.locale());
    const day = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '…');
    const dates = (from, to) => (from || to ? `${day(from)}–${day(to)}` : '');
    const when = (iso) => (iso ? new Date(iso).toLocaleString(ctx.locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' }) : '');
    const statusName = (s) => (s ? tOr(`status.${s}`, s) : '—');
    const fieldName = (f) => tOr(`an.f.${f}`, f);
    const ruleName = (r) => tOr(`an.r.${r}`, r);
    const car = (d) => [d.model, d.plate ? `#${d.plate}` : ''].filter(Boolean).join(' ');
    const conf = (n) => `<span class="an-conf" title="${esc(t('an.confHint'))}">${esc(String(n))}%</span>`;
    function fromName(f) {
      const [k, id] = String(f || '').split(':');
      return tOr(`an.from.${k}`, k, { n: id || '' });
    }
    const fieldValue = (f, v) => (f === 'mileage' ? `${num(v)} km` : String(v ?? ''));
    /** Бронь или аренда из группы/Автопроката — коротко */
    const cLine = (c) => [tOr(`an.k.${c.kind}`, c.kind), car(c), dates(c.from, c.to), c.name ? `(${c.name})` : ''].filter(Boolean).join(' ');
    const reqLine = (r) => [`#${r.id}`, r.name, r.model, dates(r.from, r.to)].filter(Boolean).join(' · ');
    const tile = (value, label, { warn = false } = {}) => `<li class="${warn ? 'is-warn' : ''}"><b>${esc(String(value))}</b><span>${esc(label)}</span></li>`;

    /** Что Аналитик сделал или предлагает — одной строкой */
    function actionText(kind, d) {
      if (kind === 'link') return t('an.do.link', { what: cLine(d.c || {}), req: d.requestId ? reqLine(d.request || { id: d.requestId }) : '' });
      if (kind === 'status') {
        return t(d.src === 'group' ? 'an.do.statusGroup' : 'an.do.statusPortal', { car: car(d), portal: statusName(d.portalStatus), ws: statusName(d.wsStatus) });
      }
      if (kind === 'field') return t('an.do.field', { car: car(d), field: fieldName(d.field), value: fieldValue(d.field, d.value), from: fromName(d.from) });
      if (kind === 'merge') return t('an.do.merge', { list: (d.requests || []).map((r) => `#${r.id}`).join(', '), main: `#${d.mainId}` });
      return kind;
    }

    /* -------------------------------------------------------------- Экран */

    function render() {
      return `<div class="an">${renderHead()}${renderBody()}</div>`;
    }

    function renderHead() {
      return `<section class="card an-head">
        <h2>🔎 ${esc(t('tab.analyst'))}</h2>
        <p class="muted">${esc(t('an.lead'))}</p>
      </section>`;
    }

    function renderBody() {
      if (st.failed) return `<p class="empty">${esc(t('app.loadFailed'))}</p>`;
      if (!st.data) return `<p class="empty">${esc(t('app.loading'))}</p>`;
      const d = st.data;
      const msg = st.msg ? `<p class="md-status${st.msg.error ? ' is-error' : ''}" role="status">${esc(st.msg.text)}</p>` : '';
      const off = d.on ? '' : `<section class="card an-off"><h3>⏸️ ${esc(t('an.off'))}</h3><p>${esc(t('an.offText'))}</p>
        <button type="button" class="btn btn--small" data-an-team>🪪 ${esc(t('an.offOpen'))}</button></section>`;
      const s = d.summary || {};
      const stats = `<section class="card an-sum"><ul class="tm-stats an-stats">
        ${d.dry ? tile(s.planned, `🧪 ${t('an.t.planned')}`, { warn: s.planned > 0 }) : ''}
        ${tile(s.hypotheses, `❓ ${t('an.t.hyps')}`, { warn: s.hypotheses > 0 })}
        ${tile(s.applied24h, `✅ ${t('an.t.done')}`)}
        ${tile(s.undone, `↩ ${t('an.t.undone')}`)}
      </ul>${msg}</section>`;
      return `${off}${stats}${renderDry()}${renderHyps()}${renderQuestions()}${renderJournal()}${renderMissing()}${renderWs()}${renderRules()}${renderSettings()}`;
    }

    /** Пробный режим: план и «Применить» */
    function renderDry() {
      const d = st.data;
      if (!d.dry && !d.plan.length) return '';
      const list = d.plan.length
        ? `<ul class="an-list">${d.plan.map((a) => `<li class="an-item"><span class="an-item__icon">${KIND_ICON[a.kind] || '•'}</span>
            <span class="an-item__text">${esc(actionText(a.kind, a.data))}<small class="muted"> · ${esc(ruleName(a.rule))} ${conf(a.confidence)}</small></span></li>`).join('')}</ul>`
        : `<p class="muted">${esc(t('an.planEmpty'))}</p>`;
      const apply = d.plan.length ? `<button type="button" class="btn btn--primary" data-an-apply${st.busy ? ' disabled' : ''}>✅ ${esc(t('an.apply', { n: d.plan.length }))}</button>` : '';
      return `<section class="card an-dry">
        <h3>🧪 ${esc(t('an.dryTitle'))}</h3>
        <p class="muted jr-small">${esc(t(d.dry ? 'an.dryText' : 'an.planLeft'))}</p>
        ${list}${apply}
      </section>`;
    }

    /** Гипотезы: Аналитик не уверен — спрашивает */
    function renderHyps() {
      const d = st.data;
      const list = d.hypotheses.map((h) => {
        const x = h.data;
        let q = '';
        let opts = [];
        if (h.kind === 'link') {
          q = t('an.q.link', { what: cLine(x.c || {}) });
          opts = [...(x.requests || []).map((r) => [String(r.id), reqLine(r), String(x.best) === String(r.id)]), ['none', t('an.q.none'), false]];
        } else if (h.kind === 'merge') {
          q = t('an.q.merge', { name: x.name || '—', list: (x.requests || []).map((r) => reqLine(r)).join('; '), main: `#${x.mainId}` });
          opts = [['yes', t('an.q.mergeYes', { main: `#${x.mainId}` }), false], ['no', t('an.q.mergeNo'), false]];
        } else if (h.kind === 'status') {
          q = t('an.q.status', { car: car(x), portal: statusName(x.portalStatus), ws: statusName(x.wsStatus) });
          opts = [['portal', t('an.q.portal'), x.best === 'portal'], ['ws', t('an.q.ws'), x.best === 'ws']];
        } else if (h.kind === 'field') {
          q = t('an.q.field', { car: car(x), field: fieldName(x.field) });
          opts = [...(x.values || []).map((v) => [String(v.value), `${fieldValue(x.field, v.value)} — ${fromName(v.from)}`, String(x.best) === String(v.value)]), ['none', t('an.q.noneField'), false]];
        }
        const btns = opts.map(([a, label, best]) => `<button type="button" class="btn btn--small${best ? ' btn--primary' : ''}" data-an-decide="${esc(String(h.id))}" data-an-answer="${esc(a)}"${st.busy ? ' disabled' : ''}>${best ? '⭐ ' : ''}${esc(label)}</button>`).join('');
        return `<li class="an-hyp">
          <p><span class="an-item__icon">${KIND_ICON[h.kind] || '❓'}</span> ${esc(q)}</p>
          <p class="muted jr-small">${esc(ruleName(h.rule))} · ${esc(when(h.at))}</p>
          <div class="an-btns">${btns}</div>
        </li>`;
      }).join('');
      const decided = d.decided.length ? `<details class="an-more"><summary>${esc(t('an.decided', { n: d.decided.length }))}</summary>
        <ul class="an-list">${d.decided.map((h) => `<li class="an-item"><span class="an-item__icon">${h.state === 'yes' ? '✅' : '✖️'}</span>
          <span class="an-item__text">${esc(t(`an.hk.${h.kind}`))}: ${esc(h.answer === 'none' || h.answer === 'no' ? t('an.q.no') : h.answer)}
          <small class="muted"> · ${esc(h.decidedBy || '')} · ${esc(when(h.decidedAt))}</small></span></li>`).join('')}</ul></details>` : '';
      return `<section class="card an-hyps">
        <h3>❓ ${esc(t('an.hypsTitle'))}</h3>
        <p class="muted jr-small">${esc(t('an.hypsLead'))}</p>
        ${list ? `<ul class="an-list an-list--hyps">${list}</ul>` : `<p class="muted">${esc(t('an.hypsNone'))}</p>`}
        ${decided}
      </section>`;
    }

    /** Вопросы в рабочей группе (analystQuestions.js) */
    function renderQuestions() {
      const qs = st.data.questions;
      if (!qs) return '';
      const list = (qs.list || []).map((x) => `<li class="an-item"><span class="an-item__icon">${Q_ICON[x.state] || '❓'}</span>
        <span class="an-item__text">${x.plate ? `<b>${esc(x.plate)}</b> ` : ''}${esc(x.text || '')}
        ${x.answer ? `<br><small>💬 ${esc(x.answer)}</small>` : ''}
        <small class="muted"> · ${esc(tOr(`an.qs.${x.state}`, x.state))} · ${esc(when(x.at))}</small></span></li>`).join('');
      return `<section class="card an-qs">
        <h3>💬 ${esc(t('an.qsTitle'))}</h3>
        <p class="muted jr-small">${esc(t(qs.on ? 'an.qsLead' : 'an.qsOff'))}</p>
        ${list ? `<ul class="an-list">${list}</ul>` : `<p class="muted">${esc(t('an.qsNone'))}</p>`}
      </section>`;
    }

    /** Журнал: что сделал сам, с «Отменить» */
    function renderJournal() {
      const d = st.data;
      const all = d.journal;
      const shown = st.journalAll ? all : all.slice(0, 15);
      const verdict = (a) => (a.state === 'undone' ? `↩ ${t('an.undoneBy', { name: a.undoneBy || '—' })}` : a.verdict === 'ok' ? `✅ ${t('an.v.ok')}` : a.verdict === 'wrong' ? `❌ ${t('an.v.wrong')}` : `⏳ ${t('an.v.wait')}`);
      const rows = shown.map((a) => `<li class="an-item${a.state === 'undone' ? ' is-undone' : ''}"><span class="an-item__icon">${KIND_ICON[a.kind] || '•'}</span>
        <span class="an-item__text">${esc(actionText(a.kind, a.data))}
          <small class="muted"> · ${esc(when(a.appliedAt || a.at))} · ${esc(ruleName(a.rule))} ${conf(a.confidence)} · ${esc(verdict(a))}</small></span>
        ${a.state === 'applied' ? `<button type="button" class="btn btn--small" data-an-undo="${esc(String(a.id))}"${st.busy ? ' disabled' : ''}>↩ ${esc(t('an.undo'))}</button>` : ''}
      </li>`).join('');
      const more = all.length > shown.length ? `<button type="button" class="an-link" data-an-all>${esc(t('an.showAll', { n: all.length }))}</button>` : '';
      return `<section class="card an-journal">
        <h3>📜 ${esc(t('an.journal'))}</h3>
        <p class="muted jr-small">${esc(t('an.journalLead'))}</p>
        ${rows ? `<ul class="an-list">${rows}</ul>${more}` : `<p class="muted">${esc(t('an.journalNone'))}</p>`}
      </section>`;
    }

    /** Чего не хватает в карточках техники */
    function renderMissing() {
      const m = st.data.missing;
      if (!m) return '';
      const rows = m.fields.map((f) => {
        const open = st.open.has(f.field);
        const cars = open && f.n ? `<ul class="an-cars">${f.cars.map((c) => `<li><button type="button" class="an-link" data-an-car="${esc(c.plate)}">${esc(c.plate)}</button> <span class="muted">${esc(c.model)}</span></li>`).join('')}</ul>` : '';
        return `<li class="an-miss${f.n ? '' : ' is-ok'}">
          <button type="button" class="an-miss__top" data-an-miss="${esc(f.field)}"${f.n ? '' : ' disabled'} aria-expanded="${open}">
            <span>${FIELD_ICON[f.field] || '•'} ${esc(fieldName(f.field))}</span>
            <b>${f.n ? esc(t('an.missN', { n: f.n, total: m.total })) : `✅ ${esc(t('an.missNone'))}`}</b>
            ${f.n ? `<span class="muted" aria-hidden="true">${open ? '▴' : '▾'}</span>` : ''}
          </button>${cars}
        </li>`;
      }).join('');
      return `<section class="card an-missing">
        <h3>🧩 ${esc(t('an.missing'))}</h3>
        <p class="muted jr-small">${esc(t('an.missingLead'))}</p>
        <ul class="an-list">${rows}</ul>
      </section>`;
    }

    /** Автопрокат: «только в Автопрокате» и выключенная сверка */
    function renderWs() {
      const d = st.data;
      const link = `<button type="button" class="an-link" data-goto="settings" data-goto-set="links">🔌 ${esc(t('an.wsSettings'))}</button>`;
      if (!d.wsCompare) return `<section class="card an-ws"><h3>🗂 ${esc(t('an.wsTitle'))}</h3><p class="muted jr-small">${esc(t('an.wsOff'))}</p>${link}</section>`;
      const w = d.wsOnly || { n: 0, list: [] };
      const list = w.n ? `<ul class="an-list">${w.list.map((x) => `<li class="an-item"><span class="an-item__icon">${x.kind === 'rent' ? '🔑' : '🔖'}</span>
        <span class="an-item__text"><b>${esc(x.plate)}</b> ${esc(x.model || '')} · ${esc(tOr(`an.k.${x.kind}`, x.kind))} ${esc(dates(x.from, x.to))}</span></li>`).join('')}</ul>` : '';
      return `<section class="card an-ws">
        <h3>🗂 ${esc(t('an.wsTitle'))}</h3>
        <p class="jr-small">${w.n ? `⚠️ ${esc(t('an.wsOnly', { n: w.n }))}` : `✅ ${esc(t('an.wsOnlyNone'))}`}</p>
        <p class="muted jr-small">${esc(t('an.wsLead'))}</p>
        ${list}${link}
      </section>`;
    }

    /** Точность правил: учёба */
    function renderRules() {
      const rows = st.data.rules.map((r) => {
        const total = r.applied + r.rejected;
        const pct = total ? `${r.pct}%` : '—';
        const down = r.now < r.base ? ` <small class="an-warn">(${esc(t('an.demoted', { base: r.base }))})</small>` : '';
        // data-l — подпись столбца: на телефоне строка правила складывается в карточку
        const l = (k) => `data-l="${esc(t(`an.th.${k}`))}"`;
        return `<tr><td>${esc(ruleName(r.rule))}</td><td ${l('conf')}>${esc(String(r.now))}%${down}</td><td ${l('done')}>${esc(num(r.applied))}</td><td ${l('fixed')}>${esc(num(r.undone + r.rejected))}</td><td ${l('pct')}><b>${esc(pct)}</b></td></tr>`;
      }).join('');
      return `<section class="card an-rules">
        <h3>🎯 ${esc(t('an.rules'))}</h3>
        <p class="muted jr-small">${esc(t('an.rulesLead'))}</p>
        <div class="an-table"><table>
          <thead><tr><th>${esc(t('an.th.rule'))}</th><th>${esc(t('an.th.conf'))}</th><th>${esc(t('an.th.done'))}</th><th>${esc(t('an.th.fixed'))}</th><th>${esc(t('an.th.pct'))}</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
      </section>`;
    }

    /** Настройки: пробный режим, порог, задачи, «Проверить сейчас» */
    function renderSettings() {
      const d = st.data;
      const tasks = ['links', 'status', 'fields', 'questions'].map((k) => `<li class="${d.tasks[k] ? 'is-on' : 'is-off'}">${d.tasks[k] ? '✅' : '⛔'} ${esc(t(`an.task.${k}`))}</li>`).join('');
      const dis = st.busy ? ' disabled' : '';
      return `<section class="card an-set">
        <h3>⚙ ${esc(t('an.settings'))}</h3>
        <label class="mk-check"><input type="checkbox" data-an-dry${d.dry ? ' checked' : ''}${dis}> ${esc(t('an.dryToggle'))}</label>
        <p class="muted jr-small">${esc(t('an.dryHint'))}</p>
        <div class="an-thr">
          <label for="an-threshold">${esc(t('an.threshold'))}</label>
          <input id="an-threshold" type="number" min="80" max="99" step="1" value="${esc(String(d.threshold))}" inputmode="numeric">
          <button type="button" class="btn btn--small" data-an-thr${dis}>${esc(t('an.save'))}</button>
        </div>
        <p class="muted jr-small">${esc(t('an.thresholdHint'))}</p>
        <div class="mk-label">${esc(t('an.tasks'))}</div>
        <ul class="set-bot__sees">${tasks}</ul>
        <div class="an-btns">
          <button type="button" class="btn btn--small" data-an-run${dis || (d.on ? '' : ' disabled')}>🔄 ${esc(t('an.run'))}</button>
          <button type="button" class="btn btn--small" data-goto="access">🔐 ${esc(t('an.rights'))}</button>
          <button type="button" class="btn btn--small" data-an-team>🪪 ${esc(t('an.card'))}</button>
        </div>
      </section>`;
    }

    /* ----------------------------------------------------------- События */

    const ERR = { gone: 'an.err.gone', already_decided: 'an.err.decided', bad_threshold: 'an.err.threshold', analyst_off: 'an.err.off', not_applied: 'an.err.gone' };
    async function act(key, path, body, okText) {
      st.busy = key;
      st.msg = null;
      ctx.rerender();
      try {
        const r = await api(path, { body: body || {} });
        st.msg = { text: typeof okText === 'function' ? okText(r) : okText };
        await load();
      } catch (err) {
        const code = err?.code || err?.message || '';
        st.msg = { error: true, text: t(ERR[code] || 'an.err.other') };
      }
      st.busy = '';
      ctx.rerender();
    }

    function onClick(event) {
      const el = event.target;
      if (el.closest('[data-an-apply]')) {
        if (!window.confirm(t('an.applyAsk', { n: st.data?.plan.length || 0 }))) return true;
        act('apply', '/analyst/apply', {}, (r) => t('an.applied', { n: r.applied || 0, skip: r.skipped || 0 }));
        return true;
      }
      const dec = el.closest('[data-an-decide]');
      if (dec) {
        act('decide', '/analyst/decide', { id: Number(dec.dataset.anDecide), answer: dec.dataset.anAnswer }, t('an.decidedOk'));
        return true;
      }
      const undo = el.closest('[data-an-undo]');
      if (undo) {
        if (!window.confirm(t('an.undoAsk'))) return true;
        act('undo', '/analyst/undo', { id: Number(undo.dataset.anUndo) }, t('an.undoneOk'));
        return true;
      }
      const dry = el.closest('[data-an-dry]');
      if (dry) {
        act('dry', '/analyst/settings', { dry: dry.checked }, t(dry.checked ? 'an.dryOn' : 'an.dryOff'));
        return true;
      }
      if (el.closest('[data-an-thr]')) {
        const v = Number(document.getElementById('an-threshold')?.value);
        act('thr', '/analyst/settings', { threshold: v }, t('an.saved'));
        return true;
      }
      if (el.closest('[data-an-run]')) {
        act('run', '/analyst/run', {}, (r) => t('an.ran', { done: r.applied || 0, planned: r.planned || 0, asked: r.asked || 0 }));
        return true;
      }
      if (el.closest('[data-an-all]')) { st.journalAll = true; ctx.rerender(); return true; }
      const miss = el.closest('[data-an-miss]');
      if (miss) {
        const f = miss.dataset.anMiss;
        if (st.open.has(f)) st.open.delete(f); else st.open.add(f);
        ctx.rerender();
        return true;
      }
      const c = el.closest('[data-an-car]');
      if (c) { ctx.openVehicle(c.dataset.anCar); return true; }
      if (el.closest('[data-an-team]')) { ctx.openTeamMember('ai:analyst'); return true; }
      return false;
    }

    // Пока что-то раскрыто или идёт действие — фоновое обновление вкладку не перерисовывает
    const canRefresh = () => !st.loading && !st.busy && st.open.size === 0 && !st.journalAll;

    return { load, render, onClick, canRefresh };
  }

  window.STAFF_ANALYST = { create };
})();
