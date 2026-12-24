/*
 * «🪪 Персонал» → «💰 Мотивация» (владелец и админ): калькулятор премий менеджеров на данных портала.
 *   - Период: эта / прошлая неделя, этот / прошлый месяц. Схема: утверждённая или черновик, «Сравнить».
 *   - Итоги: премии, % от выручки, сгорело (ошибки, условия), штрафы, оклады; командный план по месяцам.
 *   - Люди: премия, из чего она, % к окладу; нажатие — недели, случаи, ошибки, каждое начисление.
 *   - «⚙ Ставки и условия»: ставки (฿ или %), нерабочие окна, сезоны (множитель, план, фонд),
 *     условия недели, кто участвует. «Сохранить черновик» пересчитывает; «Утвердить с даты» — действует.
 * Расчёт — server/src/motivation.js. Тексты — i18n (mv.*).
 */
(function () {
  'use strict';

  const RATE_KEYS = ['offHours', 'sale', 'walkIn', 'extras', 'issue', 'return', 'extension'];
  const PERIODS = ['week', 'lastWeek', 'month', 'lastMonth'];
  const TYPE_ICON = { offHours: '🌙', sale: '🤝', walkIn: '🚶', extras: '➕', issue: '🔑', return: '↩', extension: '⏩', plan: '🎯' };
  const ITEMS_SHOWN = 30;
  const MAX_WINDOWS = 4;
  const DAY_MS = 86400000;
  const BKK_MS = 7 * 3600000;

  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  const today = () => iso(Date.now() + BKK_MS);
  const addDays = (day, n) => iso(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS);
  const monday = (day) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
  /** Даты периода по времени Пхукета: [с, по] */
  function rangeOf(period) {
    const d = today();
    if (period === 'week') return [monday(d), d];
    if (period === 'lastWeek') { const m = addDays(monday(d), -7); return [m, addDays(m, 6)]; }
    const first = `${d.slice(0, 7)}-01`;
    if (period === 'lastMonth') { const end = addDays(first, -1); return [`${end.slice(0, 7)}-01`, end]; }
    return [first, d];
  }
  const clone = (x) => JSON.parse(JSON.stringify(x));

  function create(ctx) {
    const { api, t, esc } = ctx;
    const st = {
      period: 'month', which: null, compare: false,
      data: null, failed: false, loading: false, key: null,
      open: null, allItems: false,
      // edit — схема в форме (перерисовка не теряет ввод), dirty — есть несохранённые правки
      edit: null, dirty: false, busy: false, msg: null, since: today()
    };

    const locale = () => (ctx.locale ? ctx.locale() : 'ru-RU');
    const num = (v, digits = 0) => Number(v || 0).toLocaleString(locale(), { maximumFractionDigits: digits });
    const thb = (v) => `${num(Math.round(v || 0))} ฿`;
    const dayLabel = (d) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString(locale(), { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '—');
    const when = (s) => (s ? new Date(s).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' }) : '—');
    const monthName = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString(locale(), { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const people = () => (ctx.people ? ctx.people() : []).filter((p) => p.kind === 'person' && !p.main && p.status !== 'fired');
    const roleName = (id, role) => people().find((p) => String(p.id) === String(id))?.roleName || role || '';

    /* ------------------------------------------------------------ Данные */

    async function load(force = false) {
      const [from, to] = rangeOf(st.period);
      const q = new URLSearchParams({ from, to });
      if (st.which) q.set('scheme', st.which);
      if (st.compare) q.set('compare', '1');
      const key = q.toString();
      if (!force && st.key === key && st.data) { ctx.rerender(); return; }
      st.key = key;
      st.loading = true;
      st.failed = false;
      ctx.rerender();
      try {
        const data = await api(`/team/motivation?${key}`);
        if (st.key !== key) return;
        st.data = data;
        st.which = data.which;
        if (!st.dirty) st.edit = clone(data.draft.scheme);
      } catch {
        if (st.key === key) st.failed = true;
      }
      st.loading = false;
      ctx.rerender();
    }

    async function post(path, body, done) {
      st.busy = true;
      st.msg = null;
      ctx.rerender();
      try {
        await api(path, { body });
        st.dirty = false;
        st.msg = { ok: true, text: done };
        st.busy = false;
        return true;
      } catch (err) {
        st.msg = { ok: false, text: t(`mv.err.${err?.code}`) !== `mv.err.${err?.code}` ? t(`mv.err.${err.code}`) : t('tm.err.failed') };
        st.busy = false;
        ctx.rerender();
        return false;
      }
    }

    /* ------------------------------------------------------------ Экран */

    function render() {
      return `<div class="mv">${renderHead()}${st.data ? renderPeople() : ''}${renderScheme()}</div>`;
    }

    function renderHead() {
      const d = st.data;
      const periods = PERIODS.map((p) => `<button type="button" class="chip" data-mv-period="${p}" aria-pressed="${st.period === p}">${esc(t(`mv.per.${p}`))}</button>`).join('');
      const schemes = d?.approved
        ? `<div class="chips"><span class="muted jr-small">${esc(t('mv.scheme'))}</span>
            ${['approved', 'draft'].map((w) => `<button type="button" class="chip" data-mv-which="${w}" aria-pressed="${st.which === w}">${esc(t(`mv.which.${w}`))}</button>`).join('')}
            <button type="button" class="chip" data-mv-compare aria-pressed="${st.compare}">⚖ ${esc(t('mv.compare'))}</button></div>`
        : '';
      let state = '';
      if (d) {
        state = d.approved
          ? `<p class="mv-state">✅ ${esc(t('mv.approvedSince', { day: dayLabel(d.approved.since), by: d.approved.by || '—' }))}</p>`
          : `<p class="mv-state mv-state--draft">📝 ${esc(t('mv.notApproved'))}</p>`;
        if (d.approved && !d.draft.fresh) state += `<p class="muted jr-small">📝 ${esc(t('mv.hasDraft', { by: d.draft.by || '—', at: when(d.draft.at) }))}</p>`;
      }
      let body = '';
      if (st.failed) body = `<p class="error">${esc(t('app.loadFailed'))}</p>`;
      else if (!d) body = `<p class="muted">${esc(t('app.loading'))}</p>`;
      else {
        const tt = d.totals;
        const cmp = d.compare ? `<li><b>${esc(thb(d.compare.totals.bonus))}</b><span>⚖ ${esc(t(`mv.cmp.${d.compare.which}`))}</span></li>` : '';
        body = `<ul class="tm-stats mv-stats">
            <li><b>${esc(thb(tt.bonus))}</b><span>💰 ${esc(t('mv.st.bonus'))}</span></li>
            <li><b>${tt.pctOfRevenue === null ? '—' : `${esc(num(tt.pctOfRevenue, 1))}%`}</b><span>📊 ${esc(t('mv.st.revenue', { sum: thb(d.revenue) }))}${tt.pctOfProfit == null ? '' : ` · ${esc(t('mv.st.profitPct', { pct: num(tt.pctOfProfit, 1) }))}`}</span></li>
            <li><b>${esc(thb(tt.burned))}</b><span>🔥 ${esc(t('mv.st.burned'))}</span></li>
            <li><b>${esc(thb(tt.penalties))}</b><span>⚠ ${esc(t('mv.st.penalties'))}</span></li>
            <li><b>${esc(thb(tt.salary))}</b><span>👛 ${esc(t('mv.st.salary'))}</span></li>${cmp}
          </ul>
          ${d.profit == null ? '' : `<p class="mv-money">${esc(t(d.investors ? 'mv.moneyInv' : 'mv.money', { rev: thb(d.revenue), exp: thb(d.expenses), inv: thb(d.investors || 0), profit: thb(d.profit) }))}</p>`}
          ${d.since && d.since > d.from ? `<p class="muted jr-small">⏪ ${esc(t('mv.beforeNote', { day: dayLabel(d.since) }))}</p>` : ''}
          ${(d.notes || []).map((n) => `<p class="muted jr-small">ℹ ${esc(t(`mv.note.${n.code}`, { day: dayLabel(n.day) }))}</p>`).join('')}
          ${renderPlan(d.plan)}`;
      }
      return `<section class="card mv-head">
          <h3>${esc(t('tm.v.motivation'))}</h3>
          <p class="muted jr-small">${esc(t('mv.lead'))}</p>
          ${state}
          <div class="chips">${periods}</div>
          ${schemes}
          ${st.loading && d ? `<p class="muted jr-small">${esc(t('app.loading'))}</p>` : ''}
          ${body}
        </section>`;
    }

    function renderPlan(plan) {
      if (!plan?.length) return `<p class="muted jr-small">🎯 ${esc(t('mv.plan.none'))}</p>`;
      return `<ul class="mv-plan">${plan.map((m) => {
        const pct = Math.min(100, m.pct || 0);
        const mark = m.reached ? (m.complete ? `✅ ${t('mv.plan.paid', { fund: thb(m.fund) })}` : `✅ ${t('mv.plan.reached', { fund: thb(m.fund) })}`)
          : m.complete ? `✖ ${t('mv.plan.missed')}` : t('mv.plan.going', { fund: thb(m.fund) });
        return `<li><div class="mv-plan__top"><b>🎯 ${esc(monthName(m.month))}</b><span>${esc(thb(m.fact))} / ${esc(thb(m.plan))} · ${esc(num(m.pct))}%</span></div>
          <div class="mv-bar"><i style="width:${pct}%"${m.reached ? ' class="is-ok"' : ''}></i></div>
          <small class="muted">${esc(mark)}</small></li>`;
      }).join('')}</ul>`;
    }

    function renderPeople() {
      const d = st.data;
      if (!d.people.length) return `<section class="card mv-people"><h3>👤 ${esc(t('mv.people'))}</h3><p class="muted">${esc(t('mv.empty'))}</p></section>`;
      const other = new Map((d.compare?.people || []).map((x) => [String(x.id), x]));
      const rows = d.people.map((p) => {
        const open = String(st.open) === String(p.id);
        const o = d.compare ? other.get(String(p.id)) : null;
        const diff = o ? o.bonus - p.bonus : 0;
        const cmp = d.compare ? `<small class="mv-cmp">⚖ ${esc(t(`mv.cmp.${d.compare.which}`))}: <b>${esc(thb(o?.bonus || 0))}</b>${diff ? ` (${diff > 0 ? '+' : '−'}${esc(thb(Math.abs(diff)))})` : ''}</small>` : '';
        const parts = [t('mv.p.gross', { sum: thb(p.gross) })];
        if (p.burned) parts.push(`🔥 ${t('mv.p.burned', { sum: thb(p.burned) })}`);
        if (p.penalties) parts.push(`⚠ ${t('mv.p.penalties', { sum: thb(p.penalties) })}`);
        if (p.planBonus) parts.push(`🎯 ${t('mv.p.plan', { sum: thb(p.planBonus) })}`);
        return `<li class="mv-row${open ? ' is-open' : ''}">
            <button type="button" class="mv-row__head" data-mv-open="${esc(p.id)}" aria-expanded="${open}">
              <span class="mv-row__who"><b>${esc(p.name)}</b><small class="muted">${esc(roleName(p.id, p.role))} · ${esc(t('mv.p.days', { n: p.days }))}${p.active === false ? ` · ${esc(t('mv.p.off'))}` : ''}</small></span>
              <span class="mv-row__sum"><b>${esc(thb(p.bonus))}</b><small class="muted">${p.pctOfSalary === null ? '' : esc(t('mv.p.ofSalary', { pct: p.pctOfSalary, salary: thb(p.salary) }))}</small></span>
            </button>
            <p class="mv-row__parts muted jr-small">${esc(parts.join(' · '))}</p>
            ${p.wouldBe ? `<p class="muted jr-small">⏪ ${esc(t('mv.p.wouldBe', { sum: thb(p.wouldBe), day: dayLabel(d.since) }))}</p>` : ''}
            ${cmp}
            ${open ? renderDetail(p) : ''}
          </li>`;
      }).join('');
      return `<section class="card mv-people"><h3>👤 ${esc(t('mv.people'))}</h3><ul class="mv-rows">${rows}</ul></section>`;
    }

    function renderDetail(p) {
      const d = st.data;
      const weeks = p.weeks.length ? `<div class="mv-scroll"><table class="mv-weeks">
          <thead><tr><th>${esc(t('mv.w.week'))}</th><th>${esc(t('mv.w.gross'))}</th><th>⏳</th><th>💬</th><th>🔴</th><th>${esc(t('mv.w.penalty'))}</th><th>🔥</th><th>${esc(t('mv.w.bonus'))}</th></tr></thead>
          <tbody>${p.weeks.map((w) => `<tr${w.burned ? ' class="is-burned"' : ''}>
            <td>${esc(dayLabel(w.week))}–${esc(dayLabel(addDays(w.week, 6)))}</td><td>${esc(thb(w.gross))}</td>
            <td>${w.untaken || ''}</td><td>${w.unanswered || ''}</td><td>${w.errors.length || ''}</td>
            <td>${w.penalty ? esc(thb(w.penalty)) : ''}</td><td>${w.burned ? esc(thb(w.burned)) : ''}</td><td><b>${esc(thb(w.bonus))}</b></td></tr>`).join('')}</tbody>
        </table></div>
        <p class="muted jr-small">${esc(t('mv.w.legend', { untaken: d.scheme.rules.untaken.minutes, unanswered: d.scheme.rules.unanswered.minutes }))}</p>` : '';
      const months = p.months.map((m) => `<li>${m.low ? '⚠' : '📈'} ${esc(t('mv.m.result', { month: monthName(m.month), result: m.result, taken: m.taken, pct: m.pct }))}${m.low ? ` — ${esc(t('mv.m.low', { pct: d.scheme.rules.monthResult.pct, x: d.scheme.rules.monthResult.factor }))}` : ''}</li>`).join('');
      const errors = p.errors.map((e) => `<li>🔴 ${esc(e.title || e.code)}${e.plate ? ` · ${esc(e.plate)}` : ''}${e.req ? ` · #${esc(e.req)}` : ''} <small class="muted">${esc(when(e.since))} → ${e.open ? esc(t('mv.e.open')) : esc(when(e.until))} · ${esc(t('mv.e.week', { day: dayLabel(e.week) }))}</small></li>`).join('');
      const cases = p.cases.map((c) => `<li>${c.rule === 'untaken' ? '⏳' : '💬'} ${esc(t(`mv.c.${c.rule}`, { req: c.req, min: c.minutes }))} <small class="muted">${esc(when(c.at))}</small></li>`).join('');
      const items = st.allItems ? p.items : p.items.slice(0, ITEMS_SHOWN);
      const used = {};
      const itemRows = items.map((it) => {
        const what = [it.req ? `#${it.req}` : '', it.plate || '', it.model && !it.plate ? it.model : ''].filter(Boolean).join(' · ');
        // Каждый коэффициент — словами (что за множитель), полное пояснение — в подсказке и в легенде под таблицей
        const flags = [];
        if (it.burned) flags.push([`🔥 ${t('mv.i.burned')}`, t('mv.k.burnedWhy')]);
        if (it.before) flags.push([`⏪ ${t('mv.i.before')}`, t('mv.k.beforeWhy')]);
        if (it.late) { used.late = true; flags.push([t('mv.k.late', { x: num(d.scheme.offHoursIssueX, 1) }), t('mv.k.lateWhy', { x: num(d.scheme.offHoursIssueX, 1) })]); }
        if (it.factor) {
          used.month = true;
          flags.push([t('mv.k.month', { pct: d.scheme.rules.monthResult.pct, x: num(it.factor, 2) }), t('mv.k.monthWhy', { pct: d.scheme.rules.monthResult.pct, x: num(it.factor, 2) })]);
        }
        if (it.mult && it.mult !== 1) {
          used.season = true;
          flags.push([t('mv.k.season', { season: it.season || '—', x: num(it.mult, 2) }), t('mv.k.seasonWhy', { season: it.season || '—', x: num(it.mult, 2) })]);
        }
        if (it.type === 'plan') { used.share = true; flags.push([t('mv.i.share', { pct: it.share }), t('mv.k.shareWhy')]); }
        const flagHtml = flags.map(([text, why]) => `<span${why ? ` title="${esc(why)}"` : ''}>${esc(text)}</span>`).join(' · ');
        return `<tr${it.burned || it.before ? ' class="is-burned"' : ''}>
          <td>${esc(dayLabel(it.day || (it.at || '').slice(0, 10)))}</td>
          <td>${TYPE_ICON[it.type] || '•'} ${esc(t(`mv.t.${it.type}`))}${what ? `<small class="muted"> ${esc(what)}</small>` : ''}${flags.length ? `<small class="mv-flags">${flagHtml}</small>` : ''}</td>
          <td>${it.base ? esc(thb(it.base)) : ''}</td>
          <td><b>${esc(thb(it.amount))}</b></td></tr>`;
      }).join('');
      const more = !st.allItems && p.items.length > ITEMS_SHOWN ? `<button type="button" class="link" data-mv-allitems>${esc(t('mv.i.more', { n: p.items.length - ITEMS_SHOWN }))}</button>` : '';
      // Легенда: что значит каждый коэффициент из строк выше (только те, что встретились), с настоящими значениями
      const seasonList = (d.seasons || []).map((x) => `${x.name} ×${num(d.scheme.seasons?.[x.id]?.mult ?? 1, 2)}`).join(', ');
      const legend = [
        used.season ? t('mv.k.legendSeason', { list: seasonList || '—' }) : '',
        used.month ? t('mv.k.legendMonth', { pct: d.scheme.rules.monthResult.pct, x: num(d.scheme.rules.monthResult.factor, 2) }) : '',
        used.late ? t('mv.k.legendLate', { x: num(d.scheme.offHoursIssueX, 1) }) : '',
        used.share ? t('mv.k.shareWhy') : ''
      ].filter(Boolean);
      const legendHtml = legend.length ? `<div class="mv-legend"><b>${esc(t('mv.k.title'))}</b><ul>${legend.map((x) => `<li>${esc(x)}</li>`).join('')}</ul><p class="muted">${esc(t('mv.k.formula'))}</p></div>` : '';
      return `<div class="mv-detail">
          ${weeks}
          ${months ? `<ul class="mv-list">${months}</ul>` : ''}
          ${errors ? `<h4>🔴 ${esc(t('mv.e.title'))}</h4><ul class="mv-list">${errors}</ul>` : ''}
          ${cases ? `<h4>⏳ ${esc(t('mv.c.title'))}</h4><ul class="mv-list">${cases}</ul>` : ''}
          <h4>💰 ${esc(t('mv.i.title'))}</h4>
          ${itemRows ? `<div class="mv-scroll"><table class="mv-items"><thead><tr><th>${esc(t('mv.i.day'))}</th><th>${esc(t('mv.i.what'))}</th><th>${esc(t('mv.i.base'))}</th><th>${esc(t('mv.i.amount'))}</th></tr></thead><tbody>${itemRows}</tbody></table></div>${more}${legendHtml}` : `<p class="muted">${esc(t('mv.i.none'))}</p>`}
        </div>`;
    }

    /* ------------------------------------------------------------ Ставки и условия */

    function renderScheme() {
      const s = st.edit;
      if (!s) return '';
      const d = st.data;
      const val = (v) => esc(v ?? '');
      const checked = (b) => (b ? ' checked' : '');
      const rates = RATE_KEYS.map((k) => {
        const r = s.rates[k];
        return `<div class="mv-rate">
            <label class="mv-rate__name"><input type="checkbox" name="r.${k}.on"${checked(r.on)}> ${TYPE_ICON[k]} ${esc(t(`mv.t.${k}`))}<small class="muted">${esc(t(`mv.h.${k}`))}</small></label>
            <span class="mv-rate__val">
              <input type="number" name="r.${k}.value" value="${val(r.value)}" min="0" step="any" inputmode="decimal">
              <select name="r.${k}.mode"><option value="fixed"${r.mode === 'fixed' ? ' selected' : ''}>฿</option><option value="pct"${r.mode === 'pct' ? ' selected' : ''}>%</option></select>
            </span>
          </div>`;
      }).join('');
      const windows = s.offHoursWindows.map((w, i) => `<span class="mv-win">
          <input type="time" name="w.${i}.from" value="${val(w.from)}"> – <input type="time" name="w.${i}.to" value="${val(w.to)}">
          <button type="button" class="link" data-mv-wdel="${i}" aria-label="${esc(t('mv.f.del'))}">✖</button></span>`).join('');
      const seasons = (d?.seasons || []).map((x) => {
        const v = s.seasons[x.id] || { mult: 1, plan: 0, fund: 0 };
        return `<tr><td><span class="mv-dot" style="background:${esc(x.color || '#ccc')}"></span>${esc(x.name)}</td>
          <td><input type="number" name="s.${esc(x.id)}.mult" value="${val(v.mult)}" min="0" max="5" step="0.05" inputmode="decimal"></td>
          <td><input type="number" name="s.${esc(x.id)}.plan" value="${val(v.plan)}" min="0" step="1000" inputmode="numeric"></td>
          <td><input type="number" name="s.${esc(x.id)}.fund" value="${val(v.fund)}" min="0" step="100" inputmode="numeric"></td></tr>`;
      }).join('');
      const caseRule = (k) => {
        const r = s.rules[k];
        return `<div class="mv-rule">
            <label><input type="checkbox" name="u.${k}.on"${checked(r.on)}> ${k === 'untaken' ? '⏳' : '💬'} ${esc(t(`mv.u.${k}`))}</label>
            <span class="mv-rule__f">${esc(t('mv.u.after'))} <input type="number" name="u.${k}.minutes" value="${val(r.minutes)}" min="5" max="600" step="5" inputmode="numeric"> ${esc(t('mv.u.min'))}</span>
            <span class="mv-rule__f">${esc(t('mv.u.allow'))} <input type="number" name="u.${k}.allow" value="${val(r.allow)}" min="0" max="100" step="1" inputmode="numeric"></span>
            <span class="mv-rule__f"><select name="u.${k}.mode"><option value="penalty"${r.mode === 'penalty' ? ' selected' : ''}>${esc(t('mv.u.penalty'))}</option><option value="gate"${r.mode === 'gate' ? ' selected' : ''}>${esc(t('mv.u.gate'))}</option></select>
              ${r.mode === 'penalty' ? `<input type="number" name="u.${k}.amount" value="${val(r.amount)}" min="0" step="10" inputmode="numeric"> ${esc(t('mv.u.perCase'))}` : `<input type="hidden" name="u.${k}.amount" value="${val(r.amount)}">`}</span>
          </div>`;
      };
      const e = s.rules.errors, mr = s.rules.monthResult;
      const who = people().map((p) => {
        const own = s.people[String(p.id)];
        const v = own === true ? '1' : own === false ? '0' : '';
        return `<label class="mv-who"><span>${esc(p.name)} <small class="muted">${esc(p.roleName || p.roleId || '')}</small></span>
          <select name="p.${esc(p.id)}"><option value=""${v === '' ? ' selected' : ''}>${esc(t('mv.who.role'))}</option><option value="1"${v === '1' ? ' selected' : ''}>${esc(t('mv.who.yes'))}</option><option value="0"${v === '0' ? ' selected' : ''}>${esc(t('mv.who.no'))}</option></select></label>`;
      }).join('');
      const msg = st.msg ? `<p class="${st.msg.ok ? 'ok-line' : 'error'}">${esc(st.msg.text)}</p>` : '';
      return `<section class="card mv-scheme">
          <h3>⚙ ${esc(t('mv.f.title'))}</h3>
          <p class="muted jr-small">${esc(t('mv.f.lead'))}</p>
          <form data-mv-form>
            <h4>💵 ${esc(t('mv.f.rates'))}</h4>
            <div class="mv-rates">${rates}</div>
            <h4>🌙 ${esc(t('mv.f.windows'))}</h4>
            <p class="muted jr-small">${esc(t('mv.f.windowsHint'))}</p>
            <div class="mv-wins">${windows}${s.offHoursWindows.length < MAX_WINDOWS ? `<button type="button" class="chip" data-mv-wadd>＋ ${esc(t('mv.f.add'))}</button>` : ''}</div>
            <label class="mv-rule__f">${esc(t('mv.f.lateX'))} <input type="number" name="lateX" value="${val(s.offHoursIssueX)}" min="1" max="5" step="0.1" inputmode="decimal"></label>
            <h4>🌦 ${esc(t('mv.f.seasons'))}</h4>
            <p class="muted jr-small">${esc(t('mv.f.seasonsHint'))}</p>
            ${seasons ? `<div class="mv-scroll"><table class="mv-seasons"><thead><tr><th>${esc(t('mv.f.season'))}</th><th>${esc(t('mv.f.mult'))}</th><th>${esc(t('mv.f.plan'))}</th><th>${esc(t('mv.f.fund'))}</th></tr></thead><tbody>${seasons}</tbody></table></div>` : `<p class="muted">${esc(t('mv.f.noSeasons'))}</p>`}
            <h4>📋 ${esc(t('mv.f.rules'))}</h4>
            <div class="mv-rule">
              <label><input type="checkbox" name="e.on"${checked(e.on)}> 🔴 ${esc(t('mv.u.errors'))}</label>
              <span class="mv-rule__f">${esc(t('mv.u.grace'))} <input type="number" name="e.graceHours" value="${val(e.graceHours)}" min="0" max="168" step="1" inputmode="numeric"> ${esc(t('mv.u.hours'))}</span>
              <label class="mv-rule__f"><input type="checkbox" name="e.warnings"${checked(e.warnings)}> ${esc(t('mv.u.warnings'))}</label>
            </div>
            ${caseRule('untaken')}
            ${caseRule('unanswered')}
            <div class="mv-rule">
              <label><input type="checkbox" name="m.on"${checked(mr.on)}> 📈 ${esc(t('mv.u.month'))}</label>
              <span class="mv-rule__f">${esc(t('mv.u.monthPct'))} <input type="number" name="m.pct" value="${val(mr.pct)}" min="0" max="100" step="5" inputmode="numeric">%</span>
              <span class="mv-rule__f">${esc(t('mv.u.monthX'))} ×<input type="number" name="m.factor" value="${val(mr.factor)}" min="0" max="1" step="0.1" inputmode="decimal"></span>
            </div>
            <h4>👤 ${esc(t('mv.f.who'))}</h4>
            <p class="muted jr-small">${esc(t('mv.f.whoHint'))}</p>
            <div class="mv-whos">${who}</div>
            ${msg}
            <div class="mv-actions">
              <button type="button" class="btn" data-mv-save${st.busy ? ' disabled' : ''}>💾 ${esc(t('mv.f.save'))}</button>
              ${d?.approved && st.dirty ? `<button type="button" class="link" data-mv-reset${st.busy ? ' disabled' : ''}>↺ ${esc(t('mv.f.reset'))}</button>` : ''}
              <span class="mv-approve">
                <label>${esc(t('mv.f.since'))} <input type="date" name="since" value="${val(st.since)}" max="${addDays(today(), 92)}"></label>
                <button type="button" class="btn btn--primary" data-mv-approve${st.busy ? ' disabled' : ''}>✅ ${esc(t('mv.f.approve'))}</button>
              </span>
            </div>
            ${d?.history?.length ? `<p class="muted jr-small">🕓 ${esc(t('mv.f.history'))}: ${d.history.slice(0, 5).map((h) => `${esc(dayLabel(h.since))} (${esc(h.by || '—')})`).join(', ')}</p>` : ''}
          </form>
        </section>`;
    }

    /** Форма → схема (сервер всё равно проверит и поправит значения) */
    function readForm(form) {
      const f = new FormData(form);
      const s = clone(st.edit);
      const n = (k, dflt) => { const v = f.get(k); return v === null || v === '' ? dflt : Number(v); };
      for (const k of RATE_KEYS) {
        s.rates[k] = { on: f.has(`r.${k}.on`), mode: f.get(`r.${k}.mode`) || s.rates[k].mode, value: n(`r.${k}.value`, 0) };
      }
      s.offHoursWindows = s.offHoursWindows.map((w, i) => ({ from: f.get(`w.${i}.from`) || w.from, to: f.get(`w.${i}.to`) || w.to }));
      s.offHoursIssueX = n('lateX', s.offHoursIssueX);
      for (const id of Object.keys(s.seasons)) {
        s.seasons[id] = { mult: n(`s.${id}.mult`, s.seasons[id].mult), plan: n(`s.${id}.plan`, 0), fund: n(`s.${id}.fund`, 0) };
      }
      s.rules.errors = { on: f.has('e.on'), graceHours: n('e.graceHours', s.rules.errors.graceHours), warnings: f.has('e.warnings') };
      for (const k of ['untaken', 'unanswered']) {
        s.rules[k] = { on: f.has(`u.${k}.on`), minutes: n(`u.${k}.minutes`, 30), allow: n(`u.${k}.allow`, 0), mode: f.get(`u.${k}.mode`) || 'penalty', amount: n(`u.${k}.amount`, 0) };
      }
      s.rules.monthResult = { on: f.has('m.on'), pct: n('m.pct', 90), factor: n('m.factor', 0.5) };
      const ppl = {};
      for (const [k, v] of f.entries()) if (k.startsWith('p.') && (v === '1' || v === '0')) ppl[k.slice(2)] = v === '1';
      s.people = ppl;
      st.since = f.get('since') || st.since;
      return s;
    }

    /* ------------------------------------------------------------ События */

    function onClick(event) {
      const el = event.target;
      const per = el.closest('[data-mv-period]');
      if (per) { st.period = per.dataset.mvPeriod; st.open = null; load(); return true; }
      const w = el.closest('[data-mv-which]');
      if (w) { st.which = w.dataset.mvWhich; load(); return true; }
      if (el.closest('[data-mv-compare]')) { st.compare = !st.compare; load(); return true; }
      const o = el.closest('[data-mv-open]');
      if (o) { st.open = String(st.open) === o.dataset.mvOpen ? null : o.dataset.mvOpen; st.allItems = false; ctx.rerender(); return true; }
      if (el.closest('[data-mv-allitems]')) { st.allItems = true; ctx.rerender(); return true; }
      const form = el.closest('[data-mv-form]');
      if (form && el.closest('[data-mv-wadd]')) {
        st.edit = readForm(form);
        st.edit.offHoursWindows.push({ from: '19:00', to: '22:00' });
        st.dirty = true;
        ctx.rerender();
        return true;
      }
      const del = el.closest('[data-mv-wdel]');
      if (form && del) {
        st.edit = readForm(form);
        st.edit.offHoursWindows.splice(Number(del.dataset.mvWdel), 1);
        st.dirty = true;
        ctx.rerender();
        return true;
      }
      if (form && el.closest('[data-mv-reset]')) {
        st.dirty = false;
        st.msg = null;
        st.which = 'approved';
        st.edit = null;
        load(true);
        return true;
      }
      if (form && el.closest('[data-mv-save]')) {
        st.edit = readForm(form);
        post('/team/motivation/draft', { scheme: st.edit }, t('mv.f.saved')).then((ok) => { if (ok) { st.which = 'draft'; load(true); } });
        return true;
      }
      if (form && el.closest('[data-mv-approve]')) {
        st.edit = readForm(form);
        if (!window.confirm(t('mv.f.confirm', { day: dayLabel(st.since) }))) return true;
        post('/team/motivation/approve', { since: st.since, scheme: st.edit }, t('mv.f.approved', { day: dayLabel(st.since) })).then((ok) => { if (ok) { st.which = 'approved'; load(true); } });
        return true;
      }
      return false;
    }

    // Ввод в форме: запомнить (перерисовка не теряет), смена режима штрафа — перерисовать поле суммы
    function onInput(event) {
      const form = event.target.closest?.('[data-mv-form]');
      if (!form) return false;
      st.edit = readForm(form);
      st.dirty = true;
      return true;
    }
    function onChange(event) {
      const form = event.target.closest?.('[data-mv-form]');
      if (!form) return false;
      st.edit = readForm(form);
      st.dirty = true;
      if (/^u\.\w+\.mode$/.test(event.target.name || '')) ctx.rerender();
      return true;
    }

    // Пока правят ставки или идёт сохранение — фоновое обновление экран не перерисовывает
    const canRefresh = () => !st.busy && !st.dirty && !document.activeElement?.closest?.('[data-mv-form]');

    return { load, render, onClick, onInput, onChange, canRefresh };
  }

  window.STAFF_MOTIVATION = { create };
})();
