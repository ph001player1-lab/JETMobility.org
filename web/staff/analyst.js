/* Вкладка «🔎 Аналитик» — ИИ-бот ⑦ (владелец и админ).
 *
 * Сверяет портал, рабочую группу и Автопрокат, а с шага 2 — деньги: деньги и расходы без машины
 * относит к аренде и машине, после аренды сверяет договор, группу, портал и отчёт бухгалтера.
 * Уверен — делает сам и пишет в журнал с «Отменить»;
 * не уверен — спрашивает здесь (кнопки ответа). Первый запуск — пробный: план, который владелец
 * или админ «Применяет». Ещё: вопросы в рабочей группе, точность правил, чего не хватает в карточках.
 * Сервер: server/src/analyst.js (GET /api/staff/analyst и POST …/apply, undo, decide, settings, run).
 */
(function () {
  'use strict';

  const FIELD_ICON = { vin: '🔢', mileage: '🛞', year: '📅', color: '🎨', taxUntil: '🧾', cascoUntil: '🛡', serviceDate: '🔧' };
  const KIND_ICON = { link: '🔗', status: '✅', field: '✍️', merge: '🧩', pay: '💰', expense: '🧾', money: '⚖️' };
  // Вопрос ещё не решён — значок вопроса (✅ выглядел как «уже сделано»)
  const HYP_ICON = { link: '🔗', status: '❓', field: '✍️', merge: '🧩', pay: '💰', expense: '🧾', money: '⚖️' };
  const MONEY_SRC = ['contract', 'group', 'portal', 'acc'];
  const SEG_ICON = { rent: '🔑', reserve: '📅', service: '🔧' };
  const DAY_MS = 86400000;
  const CAL_SHIFT = 14;
  const Q_ICON = { queued: '🕒', asked: '❓', answered: '✅', unclear: '🤔', expired: '⌛', escalated: '📨' };

  function create(ctx) {
    const { api, t, esc } = ctx;
    // ev — «основание» с сервера (ключ: машина|сообщение|документы|первый день календаря);
    // evFrom — куда пролистан календарь; planEv — раскрытые «▸ Основание» в плане; msgOpen — раскрытые сообщения
    const st = { data: null, loading: false, failed: false, busy: '', msg: null, open: new Set(), journalAll: false,
      ev: new Map(), evFrom: new Map(), planEv: new Set(), msgOpen: new Set() };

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
    const thb = (n) => (n === null || n === undefined ? '—' : `${num(n)} ฿`);
    const quote = (s) => (s ? `«${String(s).length > 60 ? `${String(s).slice(0, 60)}…` : s}»` : '');
    const catName = (c) => tOr(`op.cat.${c}`, c || '');
    /** Деньги без машины: сумма, кто, когда, текст */
    const payLine = (p) => [thb(p.thb), p.who, day(p.day), t(p.src === 'group' ? 'an.m.srcGroup' : 'an.m.srcPortal'), quote(p.note)].filter(Boolean).join(' · ');
    /** Аренда: машина, даты, клиент и сколько уже записано */
    const rentLine = (r) => [car(r), dates(r.fromDay, r.toDay), r.client, r.num ? `№ ${r.num}` : ''].filter(Boolean).join(' · ');
    const rentPaid = (r) => (r.expected === null || r.expected === undefined ? t('an.m.paidNoExp', { got: thb(r.received) }) : t('an.m.paid', { got: thb(r.received), exp: thb(r.expected) }));
    const expLine = (e) => [thb(e.thb), catName(e.category), day(e.date), e.who, quote(e.text)].filter(Boolean).join(' · ');
    const whyText = (list) => (list || []).map((w) => tOr(`an.why.${w}`, w)).join(' · ');
    const srcName = (k) => t(`an.src.${k}`);
    const srcSum = (x, k) => x[k === 'portal' ? 'received' : k];
    const tile = (value, label, { warn = false } = {}) => `<li class="${warn ? 'is-warn' : ''}"><b>${esc(String(value))}</b><span>${esc(label)}</span></li>`;

    /** Что Аналитик сделал или предлагает — одной строкой */
    function actionText(kind, d) {
      if (kind === 'link') return t('an.do.link', { what: cLine(d.c || {}), req: d.requestId ? reqLine(d.request || { id: d.requestId }) : '' });
      if (kind === 'status') {
        return t(d.src === 'group' ? 'an.do.statusGroup' : 'an.do.statusPortal', { car: car(d), portal: statusName(d.portalStatus), ws: statusName(d.wsStatus) });
      }
      if (kind === 'field') return t('an.do.field', { car: car(d), field: fieldName(d.field), value: fieldValue(d.field, d.value), from: fromName(d.from) });
      if (kind === 'merge') return t('an.do.merge', { list: (d.requests || []).map((r) => `#${r.id}`).join(', '), main: `#${d.mainId}` });
      if (kind === 'pay') return t('an.do.pay', { money: payLine(d.pay || {}), rental: rentLine(d.rental || {}) });
      if (kind === 'expense') {
        return d.from ? t('an.do.expenseFlip', { exp: expLine(d.expense || {}), car: car(d), from: car(d.from) })
          : t('an.do.expense', { exp: expLine(d.expense || {}), car: car(d) });
      }
      return kind;
    }

    /* ------------------------------------------------ Основание для решения */

    /** Что показать рядом с вопросом или строкой плана: машина, сообщение группы, документы */
    function evParams(kind, d) {
      if (kind === 'status') return { plate: d.plate || '', msg: '', docs: '', cal: true };
      if (kind === 'link') {
        const c = d.c || {};
        const ref = String(c.ref || '');
        return { plate: c.plate || '', msg: ref.startsWith('group:') ? ref.slice(6) : '', docs: '', cal: Boolean(c.plate) };
      }
      if (kind === 'field') {
        const froms = d.values ? d.values.map((v) => v.from) : [d.from];
        const docs = froms.map((f) => /^(?:contract|return):(\d+)$/.exec(String(f || ''))).filter(Boolean).map((m) => m[1]);
        return { plate: d.plate || '', msg: '', docs: docs.join(','), cal: false };
      }
      // Деньги: машина лучшего варианта (календарь аренд), сообщение группы, строки бухгалтера ±1 день
      if (kind === 'pay') {
        const p = d.pay || {};
        const list = d.rentals || d.variants || [];
        const r = d.rental || list.find((x) => x.key === (d.best || d.rentalKey)) || list[0] || {};
        const key = String(p.key || '');
        return { plate: r.plate || '', msg: key.startsWith('g') ? key.slice(1) : '', docs: '', cal: Boolean(r.plate),
          acc: p.day ? { from: addDay(p.day, -1), to: addDay(p.day, 1), kind: 'income' } : null };
      }
      if (kind === 'expense') {
        const e = d.expense || {};
        const list = d.cars || d.variants || [];
        const c = d.vehicleId ? d : list.find((x) => String(x.vehicleId) === String(d.best)) || list[0] || {};
        return { plate: c.plate || '', msg: c.msgId || d.msgId || '', docs: '', cal: false,
          acc: e.date ? { from: addDay(e.date, -1), to: addDay(e.date, 1), kind: 'expense' } : null };
      }
      if (kind === 'money') {
        const r = d.rental || {};
        const to = addDay(r.toDay || r.fromDay, 1);
        const from = r.fromDay ? (dayNum(to) - dayNum(r.fromDay) > 39 ? addDay(to, -39) : addDay(r.fromDay, -1)) : '';
        return { plate: r.plate || '', msg: '', docs: r.contractId ? String(r.contractId) : '', cal: Boolean(r.plate),
          acc: from ? { from, to, kind: 'income' } : null };
      }
      return null;
    }

    function ensureEv(key, p, from) {
      if (st.ev.has(key)) return;
      st.ev.set(key, { loading: true });
      const qs = new URLSearchParams();
      if (p.plate) qs.set('plate', p.plate);
      if (p.msg) qs.set('msg', p.msg);
      if (p.docs) qs.set('docs', p.docs);
      if (from) qs.set('from', from);
      if (p.acc) { qs.set('accFrom', p.acc.from); qs.set('accTo', p.acc.to); qs.set('accKind', p.acc.kind); }
      setTimeout(async () => {
        try {
          st.ev.set(key, { data: await api(`/analyst/evidence?${qs}`) });
        } catch {
          st.ev.set(key, { failed: true });
        }
        ctx.rerender();
      }, 0);
    }

    const dShort = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '…');
    const dayNum = (d) => Date.parse(`${d}T00:00:00Z`) / DAY_MS;
    const addDay = (d, n) => new Date((dayNum(d) + n) * DAY_MS).toISOString().slice(0, 10);
    const span = (x) => (x.from || x.to ? `${dShort(x.from)} → ${x.to ? dShort(x.to) : '…'}` : '');

    /** Откуда в портале: отчёт группы, действие в портале, проверка */
    function sourceText(src) {
      if (!src || !src.kind || src.kind === 'none') return '';
      const vars = { at: when(src.at), by: src.by || '—' };
      if (src.kind === 'group') return t('an.ev.srcGroup', vars);
      if (src.kind === 'portal') return t('an.ev.srcPortal', vars);
      if (src.kind === 'check') return t('an.ev.srcCheck', vars);
      if (src.kind === 'ws') return t('an.ev.srcWs');
      return '';
    }

    function evSummary(x) {
      const p = x.portal;
      const w = x.ws || {};
      const portal = p ? [statusName(p.status), span(p), p.client, p.overdue ? `⚠️ ${t('an.ev.overdue')}` : ''].filter(Boolean).join(' · ') : '—';
      const pSrc = p ? sourceText(p.source) : '';
      const ws = w.off ? t('an.ev.wsOff') : w.missing ? t('an.ev.wsMissing')
        : [statusName(w.status), span(w)].filter(Boolean).join(' · ');
      const wsWhen = w.changedAt ? t('an.ev.wsChanged', { at: when(w.changedAt) }) : '';
      return `<dl class="an-ev__sum">
        <dt>🟦 ${esc(t('an.ev.portal'))}</dt><dd>${esc(portal)}${pSrc ? `<small class="muted">${esc(pSrc)}</small>` : ''}</dd>
        <dt>🟧 ${esc(t('an.ev.ws'))}</dt><dd>${esc(ws)}${wsWhen ? `<small class="muted">${esc(wsWhen)}</small>` : ''}</dd>
      </dl>`;
    }

    /** Мини-календарь: строки «Портал» и «Автопрокат», 4 недели, ◀ ▶ листают на 2 недели */
    function evCalendar(base, c) {
      if (!c) return '';
      const first = dayNum(c.from);
      const col = (d) => Math.round(dayNum(d) - first) + 1;
      const head = [];
      for (let i = 0; i < c.days; i++) {
        const d = addDay(c.from, i);
        const mon = d.endsWith('-01') || i === 0;
        head.push(`<span class="an-cal__d${d === c.today ? ' is-today' : ''}${mon ? ' is-mon' : ''}" style="grid-column:${i + 1}">${mon ? esc(dShort(d)) : esc(String(Number(d.slice(8, 10))))}</span>`);
      }
      const today = c.today >= c.from && c.today <= c.to ? `<span class="an-cal__now" style="grid-column:${col(c.today)}" aria-hidden="true"></span>` : '';
      const seg = (it, ws) => {
        const label = [statusName(it.kind), `${dShort(it.from)}–${dShort(it.to)}`, it.client].filter(Boolean).join(' · ');
        return `<span class="an-seg an-seg--${esc(it.kind)}${ws ? ' is-ws' : ''}${it.late ? ' is-late' : ''}" style="grid-column:${col(it.from)} / ${col(it.to) + 1}" title="${esc(label)}">${esc(it.client || statusName(it.kind))}</span>`;
      };
      let unknown = '';
      if (c.wsKnown) {
        if (c.wsKnown.from > c.from) unknown += `<span class="an-seg an-seg--unk" style="grid-column:1 / ${col(c.wsKnown.from)}" title="${esc(t('an.ev.wsUnknown'))}"></span>`;
        if (c.wsKnown.to < c.to) unknown += `<span class="an-seg an-seg--unk" style="grid-column:${col(c.wsKnown.to) + 1} / ${c.days + 1}" title="${esc(t('an.ev.wsUnknown'))}"></span>`;
      }
      const lane = (name, items, ws, extra = '') => `<span class="an-cal__label">${esc(name)}</span>
        <div class="an-cal__lane">${today}${extra}${items.map((it) => seg(it, ws)).join('')}</div>`;
      const wsLane = c.ws ? lane(t('an.ev.ws'), c.ws, true, unknown) : '';
      // То же текстом: на телефоне подсказку по нажатию не видно
      const lines = [...c.portal.map((it) => ({ ...it, who: t('an.ev.portal') })), ...(c.ws || []).map((it) => ({ ...it, who: t('an.ev.ws') }))]
        .sort((a, b) => a.from.localeCompare(b.from))
        .map((it) => `<li>${SEG_ICON[it.kind] || '•'} <b>${esc(it.who)}:</b> ${esc(statusName(it.kind))} ${esc(`${dShort(it.from)}–${dShort(it.to)}`)}${it.client ? ` · ${esc(it.client)}` : ''}${it.late ? ` · ⚠️ ${esc(t('an.ev.overdue'))}` : ''}</li>`).join('');
      return `<div class="an-cal">
        <div class="an-cal__nav">
          <button type="button" class="btn btn--small" data-an-cal="${esc(base)}" data-an-cal-to="${esc(addDay(c.from, -CAL_SHIFT))}" aria-label="${esc(t('an.ev.back'))}">◀</button>
          <span>📅 ${esc(dShort(c.from))} — ${esc(dShort(c.to))}</span>
          <button type="button" class="btn btn--small" data-an-cal="${esc(base)}" data-an-cal-to="${esc(addDay(c.from, CAL_SHIFT))}" aria-label="${esc(t('an.ev.fwd'))}">▶</button>
          <button type="button" class="an-link" data-an-cal="${esc(base)}" data-an-cal-to="">${esc(t('an.ev.today'))}</button>
        </div>
        <div class="an-cal__scroll"><div class="an-cal__grid" style="--days:${c.days}">
          <span class="an-cal__label"></span><div class="an-cal__head">${head.join('')}</div>
          ${lane(t('an.ev.portal'), c.portal, false)}${wsLane}
        </div></div>
        ${lines ? `<ul class="an-cal__list">${lines}</ul>` : `<p class="muted jr-small">${esc(t('an.ev.calEmpty'))}</p>`}
      </div>`;
    }

    function evMessages(list) {
      if (!list.length) return `<p class="muted jr-small">💬 ${esc(t('an.ev.noMsgs'))}</p>`;
      const rows = list.map((m) => {
        const open = st.msgOpen.has(m.id);
        const first = String(m.text || '').replace(/\s+/g, ' ').trim();
        // Сколько на самом деле фото и видео (у отчёта — и фото альбома), а не число из самого сообщения
        const counted = window.WaMedia.counts(m.photos, m.videos);
        const short = first.length > 70 ? `${first.slice(0, 70)}…` : first || counted || '—';
        const body = open ? `<div class="an-msg__body">
            ${m.text ? `<pre class="an-msg__text">${esc(m.text)}</pre>` : ''}
            ${m.media.length ? `<div class="an-msg__photos" data-zoom-group>${window.WaMedia.tiles(m.media, esc)}</div>` : ''}
            ${m.mediaMissing ? `<p class="muted jr-small">${esc(counted)} — ${esc(window.WaMedia.missing(m.mediaMissing, t))}</p>` : ''}
          </div>` : '';
        return `<li class="an-msg${m.pinned ? ' is-pinned' : ''}">
          <button type="button" class="an-msg__top" data-an-msg="${esc(m.id)}" aria-expanded="${open}">
            <span>${m.pinned ? '📌 ' : ''}${esc(when(m.ts))} · ${esc(m.author || '—')}${counted ? ` · ${esc(counted)}` : ''}</span>
            <span class="an-msg__short">«${esc(short)}»</span>
            <span class="muted" aria-hidden="true">${open ? '▴' : '▸'}</span>
          </button>${body}
        </li>`;
      }).join('');
      return `<div class="an-ev__msgs"><p class="an-ev__h">💬 ${esc(t('an.ev.msgs'))}</p><ul class="an-msgs">${rows}</ul>
        ${list.some((m) => m.pinned) ? `<p class="muted jr-small">📌 ${esc(t('an.ev.pinned'))}</p>` : ''}</div>`;
    }

    function evDocs(list) {
      if (!list.length) return '';
      return `<div class="an-ev__docs">${list.map((d) => `<button type="button" class="btn btn--small" data-an-pdf="${esc(String(d.id))}">📄 ${esc(t(d.kind === 'return' ? 'an.ev.docReturn' : 'an.ev.docContract', { n: d.number, at: dShort(String(d.at || '').slice(0, 10)) }))}</button>`).join('')}</div>`;
    }

    /** Строки отчёта бухгалтера по дням (приход — этой машины первыми; или расходы дня) */
    function evAcc(acc) {
      if (!acc) return '';
      const days = (acc.days || []).filter((x) => x.lines.length);
      const title = `📒 ${esc(t(acc.kind === 'expense' ? 'an.ev.accExp' : 'an.ev.acc'))}`;
      if (!days.length) return `<div class="an-ev__acc"><p class="an-ev__h">${title}</p><p class="muted jr-small">${esc(t('an.ev.accNone'))}</p></div>`;
      const rows = days.map((x) => `<li><b>${esc(dShort(x.day))}</b><ul>${x.lines.map((l) => `<li class="${l.mine ? 'is-mine' : ''}">${l.mine ? '👉 ' : ''}${esc(l.text)}${l.thb !== null && l.thb !== undefined ? ` — <b>${esc(thb(l.thb))}</b>` : ''}</li>`).join('')}</ul></li>`).join('');
      return `<div class="an-ev__acc"><p class="an-ev__h">${title}</p><ul class="an-acc">${rows}</ul></div>`;
    }

    /** Блок «Что известно» для вопроса или строки плана */
    function evBlock(kind, d) {
      const p = evParams(kind, d);
      if (!p || (!p.plate && !p.msg && !p.docs && !p.acc)) return '';
      const accKey = p.acc ? `${p.acc.kind}:${p.acc.from}:${p.acc.to}` : '';
      const base = `${p.plate}|${p.msg}|${p.docs}|${accKey}`;
      const from = st.evFrom.get(base) || '';
      const key = `${base}|${from}`;
      const e = st.ev.get(key);
      if (!e) ensureEv(key, p, from);
      if (!e || e.loading) return `<div class="an-ev"><p class="muted jr-small">${esc(t('app.loading'))}</p></div>`;
      if (e.failed) return `<div class="an-ev"><p class="muted jr-small">${esc(t('app.loadFailed'))}</p></div>`;
      const x = e.data;
      const car = x.plate ? `<button type="button" class="an-link" data-an-car="${esc(x.plate)}">🚗 ${esc(t('an.ev.car'))}</button>` : '';
      return `<div class="an-ev">
        <p class="an-ev__h">🔍 ${esc(t('an.ev.title'))}</p>
        ${p.cal && x.plate ? evSummary(x) : ''}
        ${p.cal ? evCalendar(base, x.cal) : ''}
        ${evDocs(x.docs || [])}
        ${evAcc(x.acc)}
        ${p.plate || p.msg ? evMessages(x.messages || []) : ''}
        ${car}
      </div>`;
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
        ? `<ul class="an-list">${d.plan.map((a) => {
          const open = st.planEv.has(a.id);
          const can = Boolean(evParams(a.kind, a.data));
          return `<li class="an-item"><span class="an-item__icon">${KIND_ICON[a.kind] || '•'}</span>
            <span class="an-item__text">${esc(actionText(a.kind, a.data))}<small class="muted"> · ${esc(ruleName(a.rule))} ${conf(a.confidence)}</small></span>
            ${can ? `<button type="button" class="an-link an-why" data-an-why="${esc(String(a.id))}" aria-expanded="${open}">${open ? '▴' : '▸'} ${esc(t('an.ev.why'))}</button>` : ''}
            ${open ? `<div class="an-item__ev">${evBlock(a.kind, a.data)}</div>` : ''}</li>`;
        }).join('')}</ul>`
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
        let vars = [];
        let sums = '';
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
        } else if (h.kind === 'pay') {
          q = t(x.after ? 'an.q.payAgain' : 'an.q.pay', { money: payLine(x.pay || {}), was: x.after ? rentLine(x.after.rental || {}) : '' });
          vars = (x.rentals || []).map((r) => ({ pct: r.pct, text: rentLine(r), sub: `${rentPaid(r)}${r.why?.length ? ` · ${whyText(r.why)}` : ''}` }));
          vars.push({ pct: x.nonePct, text: t('an.q.payNone') });
          opts = [...(x.rentals || []).map((r) => [r.key, `${car(r)} ${dates(r.fromDay, r.toDay)}`, x.best === r.key]), ['none', t('an.q.payNone'), false]];
        } else if (h.kind === 'expense') {
          q = t('an.q.expense', { exp: expLine(x.expense || {}) });
          vars = (x.cars || []).map((c) => ({ pct: c.pct, text: car(c), sub: whyText(c.why) }));
          vars.push({ pct: x.nonePct, text: t('an.q.expNone') });
          opts = [...(x.cars || []).map((c) => [String(c.vehicleId), car(c), String(x.best) === String(c.vehicleId)]), ['none', t('an.q.expNone'), false]];
        } else if (h.kind === 'money') {
          const r = x.rental || {};
          q = t('an.q.money', { rental: rentLine(r) });
          sums = `<dl class="an-ev__sum an-sums">${MONEY_SRC.map((k) => `<dt>${esc(srcName(k))}</dt><dd class="${x.best === k ? 'is-best' : ''}">${esc(thb(srcSum(x, k)))}${x.best === k ? ` <small class="muted">⭐ ${esc(t('an.q.mBest'))}</small>` : ''}</dd>`).join('')}</dl>
            <p class="muted jr-small">${esc(t('an.q.mHint'))}</p>`;
          opts = [...MONEY_SRC.filter((k) => srcSum(x, k) !== null && srcSum(x, k) !== undefined).map((k) => [k, t('an.q.mPick', { src: srcName(k), sum: thb(srcSum(x, k)) }), x.best === k]), ['ok', t('an.q.mOk'), false]];
        }
        const varList = vars.length ? `<ul class="an-vars">${vars.map((v) => `<li><b class="an-vars__pct">${esc(String(v.pct ?? 0))}%</b> <span>${esc(v.text)}${v.sub ? `<small class="muted">${esc(v.sub)}</small>` : ''}</span></li>`).join('')}</ul>` : '';
        const btns = opts.map(([a, label, best]) => `<button type="button" class="btn btn--small${best ? ' btn--primary' : ''}" data-an-decide="${esc(String(h.id))}" data-an-answer="${esc(a)}"${st.busy ? ' disabled' : ''}>${best ? '⭐ ' : ''}${esc(label)}</button>`).join('');
        return `<li class="an-hyp">
          <p><span class="an-item__icon">${HYP_ICON[h.kind] || '❓'}</span> ${esc(q)}</p>
          <p class="muted jr-small">${esc(ruleName(h.rule))} · ${esc(when(h.at))}</p>
          ${varList}${sums}
          ${evBlock(h.kind, x)}
          <div class="an-btns">${btns}</div>
        </li>`;
      }).join('');
      const decided = d.decided.length ? `<details class="an-more"><summary>${esc(t('an.decided', { n: d.decided.length }))}</summary>
        <ul class="an-list">${d.decided.map((h) => `<li class="an-item"><span class="an-item__icon">${h.state === 'yes' ? '✅' : '✖️'}</span>
          <span class="an-item__text">${esc(t(`an.hk.${h.kind}`))}: ${esc(answerText(h))}${h.data?.task ? ` · 📨 ${esc(t('an.q.task', { n: h.data.task }))}` : ''}
          <small class="muted"> · ${esc(h.decidedBy || '')} · ${esc(when(h.decidedAt))}</small></span></li>`).join('')}</ul></details>` : '';
      return `<section class="card an-hyps">
        <h3>❓ ${esc(t('an.hypsTitle'))}</h3>
        <p class="muted jr-small">${esc(t('an.hypsLead'))}</p>
        ${list ? `<ul class="an-list an-list--hyps">${list}</ul>` : `<p class="muted">${esc(t('an.hypsNone'))}</p>`}
        ${decided}
      </section>`;
    }

    /** Ответ на вопрос — словами (у денег ответ — ключ аренды или номер машины) */
    function answerText(h) {
      const a = h.answer;
      const x = h.data || {};
      if (h.kind === 'pay') return a === 'none' ? t('an.q.payNone') : rentLine((x.rentals || []).find((r) => r.key === a) || { plate: a });
      if (h.kind === 'expense') return a === 'none' ? t('an.q.expNone') : car((x.cars || []).find((c) => String(c.vehicleId) === a) || {}) || a;
      if (h.kind === 'money') return a === 'ok' ? t('an.q.mOk') : t('an.q.mPick', { src: srcName(a), sum: thb(srcSum(x, a)) });
      return a === 'none' || a === 'no' ? t('an.q.no') : a;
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
      const verdict = (a) => (a.state === 'undone' && a.data?.selfUndo ? `↩ ${t(`an.self.${a.data.selfUndo}`)}`
        : a.state === 'undone' ? `↩ ${t('an.undoneBy', { name: a.undoneBy || '—' })}` : a.verdict === 'ok' ? `✅ ${t('an.v.ok')}` : a.verdict === 'wrong' ? `❌ ${t('an.v.wrong')}` : `⏳ ${t('an.v.wait')}`);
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
      const tasks = ['links', 'status', 'fields', 'questions', 'money'].map((k) => `<li class="${d.tasks[k] ? 'is-on' : 'is-off'}">${d.tasks[k] ? '✅' : '⛔'} ${esc(t(`an.task.${k}`))}</li>`).join('');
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
        st.ev.clear();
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
      const why = el.closest('[data-an-why]');
      if (why) {
        const id = Number(why.dataset.anWhy);
        if (st.planEv.has(id)) st.planEv.delete(id); else st.planEv.add(id);
        ctx.rerender();
        return true;
      }
      const cal = el.closest('[data-an-cal]');
      if (cal) {
        if (cal.dataset.anCalTo) st.evFrom.set(cal.dataset.anCal, cal.dataset.anCalTo); else st.evFrom.delete(cal.dataset.anCal);
        ctx.rerender();
        return true;
      }
      const msg = el.closest('[data-an-msg]');
      if (msg) {
        const id = msg.dataset.anMsg;
        if (st.msgOpen.has(id)) st.msgOpen.delete(id); else st.msgOpen.add(id);
        ctx.rerender();
        return true;
      }
      const pdf = el.closest('[data-an-pdf]');
      if (pdf) { ctx.openFile(`/docs/pdf?id=${pdf.dataset.anPdf}`); return true; }
      const c = el.closest('[data-an-car]');
      if (c) { ctx.openVehicle(c.dataset.anCar); return true; }
      if (el.closest('[data-an-team]')) { ctx.openTeamMember('ai:analyst'); return true; }
      return false;
    }

    // Пока что-то раскрыто или идёт действие — фоновое обновление вкладку не перерисовывает
    const canRefresh = () => !st.loading && !st.busy && st.open.size === 0 && !st.journalAll && st.planEv.size === 0 && st.msgOpen.size === 0;

    return { load, render, onClick, canRefresh };
  }

  window.STAFF_ANALYST = { create };
})();
