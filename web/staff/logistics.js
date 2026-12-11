/* Вкладка «🚚 Логистика» — отчёт Диспетчера ⑥ по курьерам (владелец и админ, позже — помощник Логист).
 *
 * По каждому курьеру за период: поездки (отчёты в рабочей группе и операции портала), выезды вне
 * рабочего времени, смена и переработка, забытые отметки «пришёл»/«ушёл», отчёты без фото и что
 * курьеры писали в группу (это читает ИИ — коротко, без телефонов и имён клиентов).
 * Рабочий день и переработка — из «🪪 Персонал» → «⚙ Правила».
 */
(function () {
  'use strict';

  // Период: [сколько дней назад начало, сколько дней назад конец] по времени Пхукета
  const PERIODS = { today: [0, 0], yesterday: [1, 1], week: [6, 0], month: [29, 0] };
  const DAY_MS = 86400000;
  const bkkDay = (back) => new Date(Date.now() + 7 * 3600000 - back * DAY_MS).toISOString().slice(0, 10);
  const PERIOD_KEY = 'jr_lg_period';
  const TRIP_ICON = { issue: '🔑', return: '↩️', changed: '🔄' };
  const NOTE_ICON = { delay: '⏰', trip: '🛵', problem: '⚠️', question: '❓', other: '💬' };

  function create(ctx) {
    const { api, t, esc } = ctx;
    const saved = (() => { try { return localStorage.getItem(PERIOD_KEY); } catch { return null; } })();
    const st = { period: PERIODS[saved] ? saved : 'today', data: null, key: null, loading: false, failed: false, open: new Set() };

    async function load(force = false) {
      const [from, to] = PERIODS[st.period];
      const key = `${bkkDay(from)}_${bkkDay(to)}`;
      if (!force && st.key === key && st.data) { ctx.rerender(); return; }
      st.loading = true;
      ctx.rerender();
      try {
        st.data = await api(`/logistics?from=${bkkDay(from)}&to=${bkkDay(to)}`);
        st.key = key;
        st.failed = false;
      } catch {
        st.failed = true;
      }
      st.loading = false;
      ctx.rerender();
    }

    /* ---------------------------------------------------------- Помощники */

    const num = (n, digits = 0) => Number(n || 0).toLocaleString(ctx.locale(), { maximumFractionDigits: digits });
    const hh = (iso) => (iso ? new Date(iso).toLocaleTimeString(ctx.locale(), { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' }) : '—');
    const dayName = (day) => new Date(`${day}T12:00:00+07:00`).toLocaleDateString(ctx.locale(), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Bangkok' });
    const hours = (h) => t('lg.hours', { h: num(h, 1) });
    const noteText = (n) => n[ctx.lang()] || n.en || n.ru || '';
    const tile = (value, label, { warn = false, dim = false } = {}) => `<li class="${warn ? 'is-warn' : ''}${dim ? ' is-dim' : ''}"><b>${esc(String(value))}</b><span>${esc(label)}</span></li>`;
    // Часть отчёта выключена в роли Диспетчера («Доступы») — null
    const opt = (v, f) => (v === null || v === undefined ? '—' : f(v));

    /* -------------------------------------------------------------- Экран */

    function render() {
      return `<div class="lg">${renderHead()}${renderBody()}</div>`;
    }

    function renderHead() {
      const periods = Object.keys(PERIODS).map((p) => `<button type="button" class="chip" data-lg-period="${p}" aria-pressed="${st.period === p}">${esc(t(`tm.j.per.${p}`))}</button>`).join('');
      const d = st.data;
      const r = d?.rules;
      const rules = r ? `<p class="muted jr-small">${esc(t('lg.rulesLine', { from: r.dayFrom, to: r.dayTo, h: num(r.overtimeHours, 1) }))}
        <button type="button" class="lg-link" data-lg-rules>⚙ ${esc(t('lg.rulesEdit'))}</button></p>` : '';
      return `<section class="card lg-head">
        <h2>🚚 ${esc(t('tab.logistics'))}</h2>
        <p class="muted">${esc(t('lg.lead'))}</p>
        <div class="chips">${periods}</div>
        ${rules}
      </section>`;
    }

    function renderBody() {
      if (st.failed) return `<p class="empty">${esc(t('app.loadFailed'))}</p>`;
      if (!st.data) return `<p class="empty">${esc(t('app.loading'))}</p>`;
      const d = st.data;
      if (!d.on) {
        return `<section class="card lg-off"><h3>⏸️ ${esc(t('lg.off'))}</h3><p>${esc(t('lg.offText'))}</p>
          <button type="button" class="btn btn--small" data-lg-team>🪪 ${esc(t('lg.offOpen'))}</button></section>`;
      }
      const tt = d.totals;
      const stats = `<ul class="tm-stats lg-stats">
        ${tile(tt.couriers, `🛵 ${t('lg.t.couriers')}`)}
        ${tile(tt.trips, `🚗 ${t('lg.t.trips')}`)}
        ${tt.unassigned ? tile(tt.unassigned, `❔ ${t('lg.t.unassigned')}`, { warn: true }) : ''}
        ${tile(tt.offHours, `🌙 ${t('lg.t.off')}`, { warn: tt.offHours > 0 })}
        ${tile(opt(tt.overtime, (v) => hours(v)), `⏱ ${t('lg.t.overtime')}`, { warn: tt.overtime > 0, dim: tt.overtime === null })}
        ${tile(opt(tt.marks, num), `📲 ${t('lg.t.marks')}`, { warn: tt.marks > 0, dim: tt.marks === null })}
        ${tile(opt(tt.noPhoto, num), `📷 ${t('lg.t.noPhoto')}`, { warn: tt.noPhoto > 0, dim: tt.noPhoto === null })}
      </ul>`;
      const cards = d.couriers.length
        ? `<ul class="lg-list">${d.couriers.map(courier).join('')}</ul>`
        : `<p class="empty">${esc(t('lg.none'))}</p>`;
      const idle = d.idle.length ? `<p class="muted jr-small lg-idle">💤 ${esc(t('lg.idle'))}: ${esc(d.idle.join(', '))}</p>` : '';
      // Поездки без курьера: отчёт написал не курьер и «Кто вёз» не указан
      const lost = tt.unassigned ? `<p class="muted jr-small lg-idle">❔ ${esc(t('lg.unassignedHint', { n: tt.unassigned }))}</p>` : '';
      return `<section class="card lg-sum">${stats}</section>
        <section class="card lg-couriers"><h3>🛵 ${esc(t('lg.couriers'))}</h3>${cards}${idle}${lost}</section>
        ${renderNotes()}
        <p class="muted jr-small tm-note">${esc(t('lg.note'))}</p>`;
    }

    function courier(c) {
      const open = st.open.has(c.id);
      const pills = [
        `<span class="lg-pill">🚗 ${esc(ctx.tn('lg.trips', c.trips))}</span>`,
        c.offHours ? `<span class="lg-pill is-warn">🌙 ${esc(t('lg.offN', { n: c.offHours }))}</span>` : '',
        c.overtime ? `<span class="lg-pill is-warn">⏱ ${esc(t('lg.overN', { h: num(c.overtime, 1), d: c.overtimeDays }))}</span>` : '',
        c.marks ? `<span class="lg-pill is-warn">📲 ${esc(t('lg.marksN', { n: c.marks }))}</span>` : '',
        c.noPhoto ? `<span class="lg-pill is-bad">📷 ${esc(t('lg.noPhotoN', { n: c.noPhoto }))}</span>` : '',
        c.notes ? `<span class="lg-pill">💬 ${esc(String(c.notes))}</span>` : ''
      ].join('');
      return `<li class="lg-c${open ? ' is-open' : ''}">
        <button type="button" class="lg-c__top" data-lg-open="${esc(String(c.id))}" aria-expanded="${open}">
          <b>${esc(c.name)}</b><span class="muted jr-small">${esc(t('lg.daysH', { d: c.days, h: num(c.hours, 1) }))}</span>
          <span class="lg-c__arrow" aria-hidden="true">${open ? '▴' : '▾'}</span>
        </button>
        <div class="lg-pills">${pills}</div>
        ${open ? `<ul class="lg-days">${c.dayList.map(day).join('')}</ul>` : ''}
      </li>`;
    }

    function day(d) {
      const flags = [
        d.overtime ? `<span class="lg-pill is-warn">⏱ ${esc(t('lg.over', { h: num(d.overtime, 1) }))}</span>` : '',
        d.noStart ? `<span class="lg-pill is-warn">${esc(t('lg.noStart'))}</span>` : '',
        d.noEnd ? `<span class="lg-pill is-warn">${esc(t('lg.noEnd'))}</span>` : ''
      ].join('');
      const trips = d.trips.map((x) => {
        const photo = x.photos ? `📷 ${x.photos}` : `<span class="lg-bad">${esc(t('lg.noPhoto'))}</span>`;
        return `<li class="lg-trip${x.off ? ' is-off' : ''}">
          <span class="lg-trip__time">${esc(hh(x.at))}</span>
          <span>${TRIP_ICON[x.kind] || '🚗'} ${esc(t(`lg.k.${x.kind}`))}${x.plate ? ` <b>${esc(x.plate)}</b>` : ''}
            <small class="muted">${esc(t(x.src === 'op' ? 'lg.srcOp' : x.src === 'doc' ? 'lg.srcDoc' : 'lg.srcWa'))}${x.by === 'named' ? ` · 👤 ${esc(t('lg.named'))}` : ''}</small></span>
          <span class="lg-trip__flags">${x.off ? `<span class="lg-pill is-warn">🌙 ${esc(t('lg.offShort'))}</span>` : ''}${d.noPhoto === null ? '' : photo}</span>
        </li>`;
      }).join('');
      const notes = d.notes.map((n) => `<li class="lg-note">${NOTE_ICON[n.kind] || '💬'} <span class="muted">${esc(hh(n.at))}</span> ${esc(noteText(n))}</li>`).join('');
      const unread = d.unread ? `<li class="muted jr-small">⏳ ${esc(t('lg.unreadDay', { n: d.unread }))}</li>` : '';
      return `<li class="lg-day">
        <div class="lg-day__head"><b>${esc(dayName(d.day))}</b>
          <span class="muted">${esc(hh(d.start))}–${esc(hh(d.end))} · ${esc(hours(d.hours))}</span>${flags}</div>
        ${trips ? `<ul class="lg-trips">${trips}</ul>` : `<p class="muted jr-small">${esc(t('lg.noTrips'))}</p>`}
        ${notes || unread ? `<ul class="lg-notes">${notes}${unread}</ul>` : ''}
      </li>`;
    }

    function renderNotes() {
      const d = st.data;
      if (!d.tasks.notes) return '';
      const ai = d.ai && !d.ai.ok ? `<p class="md-status is-error" role="status">${esc(t(`lg.ai.${d.ai.code}`) !== `lg.ai.${d.ai.code}` ? t(`lg.ai.${d.ai.code}`) : t('lg.ai.other'))}</p>` : '';
      const unread = d.unread ? `<p class="muted jr-small">⏳ ${esc(t('lg.unread', { n: d.unread }))}</p>` : '';
      const list = d.notes.length
        ? `<ul class="lg-notes lg-notes--all">${d.notes.map((n) => `<li class="lg-note">${NOTE_ICON[n.kind] || '💬'} <span class="muted">${esc(d.from === d.to ? hh(n.at) : `${dayName(n.day)}, ${hh(n.at)}`)}</span> <b>${esc(n.name)}</b>: ${esc(noteText(n))}</li>`).join('')}</ul>`
        : `<p class="muted">${esc(t('lg.notesNone'))}</p>`;
      return `<section class="card lg-notes-card"><h3>💬 ${esc(t('lg.notes'))}</h3><p class="muted jr-small">${esc(t('lg.notesLead'))}</p>${ai}${list}${unread}</section>`;
    }

    /* ----------------------------------------------------------- События */

    function onClick(event) {
      const el = event.target;
      const p = el.closest('[data-lg-period]');
      if (p) {
        st.period = p.dataset.lgPeriod;
        try { localStorage.setItem(PERIOD_KEY, st.period); } catch { /* приватный режим — не запомним */ }
        st.open.clear();
        load();
        return true;
      }
      const o = el.closest('[data-lg-open]');
      if (o) {
        const id = Number(o.dataset.lgOpen) || o.dataset.lgOpen;
        if (st.open.has(id)) st.open.delete(id); else st.open.add(id);
        ctx.rerender();
        return true;
      }
      if (el.closest('[data-lg-rules]')) { ctx.openTeam('rules'); return true; }
      if (el.closest('[data-lg-team]')) { ctx.openTeam('structure'); return true; }
      return false;
    }

    // Пока раскрыт курьер — фоновое обновление вкладку не перерисовывает (не сворачиваем то, что смотрят)
    const canRefresh = () => !st.loading && st.open.size === 0;

    return { load: () => load(true), render, onClick, canRefresh };
  }

  window.STAFF_LOGISTICS = { create };
})();
