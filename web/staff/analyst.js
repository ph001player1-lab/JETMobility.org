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
  // Вопрос о статусе — варианты словами: значок статуса и источники, которые за него
  const ST_ICON = { free: '✅', service: '🔧', rent: '🔑', reserve: '📅', none: '🚫' };
  const SRC_ICON = { group: '💬', portal: '🟦', ws: '🟧' };
  const BKK_MS = 7 * 3600000;

  function create(ctx) {
    const { api, t, esc } = ctx;
    // ev — «основание» с сервера (ключ: машина|сообщение|документы|первый день календаря);
    // evFrom — куда пролистан календарь; planEv — раскрытые «▸ Основание» в плане; msgOpen — раскрытые сообщения
    // reason — вывод Аналитика по вопросу (id → { data, loading, failed, at }); hypEv — «Основание» вопроса
    // раскрыто/свёрнуто вручную (иначе: компьютер — раскрыто, телефон — свёрнуто); check/no — открытые панели
    // «Проверь ещё» и «Нет, по-другому»; noWhy — выбранная причина; keep — набранный текст (переживает перерисовку)
    const st = { data: null, loading: false, failed: false, busy: '', msg: null, open: new Set(), journalAll: false,
      ev: new Map(), evFrom: new Map(), planEv: new Set(), msgOpen: new Set(),
      reason: new Map(), hypEv: new Map(), check: new Set(), no: new Set(), noWhy: new Map(), keep: new Map(),
      // «Ждут вашего ответа»: статусы и данные или финансы (решение 13.12); null — где есть вопросы
      hypTab: null };
    // Финансовые вопросы — отдельным списком
    const MONEY_HYP = new Set(['pay', 'expense', 'money']);
    const REASON_TTL = 5 * 60000;
    const NO_WHY = ['saw', 'group', 'data', 'told'];
    // Ответы «ничего не менять»: «Да» по ним — не «внести», а «верно»
    const NOTHING = new Set(['none', 'no', 'ok']);
    const wide = () => window.matchMedia('(min-width: 1000px)').matches;

    /** Перерисовать, сохранив набранный текст в полях панелей */
    function rr() {
      document.querySelectorAll('[data-an-keep]').forEach((el) => st.keep.set(el.dataset.anKeep, el.value));
      // Курсор остаётся в поле, даже если в это время пришёл вывод по другому вопросу
      const a = document.activeElement;
      const k = a?.dataset?.anKeep;
      const pos = k ? [a.selectionStart, a.selectionEnd] : null;
      ctx.rerender();
      renderModal();
      if (!k) return;
      const el = document.querySelector(`[data-an-keep="${CSS.escape(k)}"]`);
      if (!el) return;
      el.focus();
      try { el.setSelectionRange(pos[0], pos[1]); } catch { /* поле без курсора */ }
    }
    const kept = (k) => esc(st.keep.get(k) || '');

    async function load() {
      st.loading = true;
      try {
        st.data = await api('/analyst');
        st.failed = false;
      } catch {
        st.failed = true;
      }
      st.loading = false;
      rr();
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
    // Срок (налог, страховка, ТО) — «10.03.2027»
    const fieldValue = (f, v) => (f === 'mileage' ? `${num(v)} km`
      : /Until$|Date$/.test(String(f || '')) && /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? `${v.slice(8, 10)}.${v.slice(5, 7)}.${v.slice(0, 4)}` : String(v ?? ''));
    /** Продление налога или страховки: «было: 10.03.2026» */
    const oldText = (d) => (d && Object.prototype.hasOwnProperty.call(d, 'old') ? (d.old ? t('an.do.old', { old: fieldValue(d.field, d.old) }) : t('an.do.oldNone')) : '');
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
    /** День по Бангкоку: из «2026-12-15» или из момента ISO */
    const bkDay = (x) => (!x ? '' : String(x).length <= 10 ? String(x) : new Date(Date.parse(x) + BKK_MS).toISOString().slice(0, 10));
    /** День — «15.12», момент — «10 дек., 18:55» */
    const atText = (x) => (!x ? '' : String(x).length <= 10 ? day(String(x)) : when(x));

    /** Статус словами: «✅ Свободна с 10 дек., 18:55», «🔧 В сервисе до 15.12», «📅 Бронь 15.12–23.12» */
    function statusWords(o) {
      const ic = ST_ICON[o.status] || '❓';
      if (o.status === 'none') return `${ic} ${t('an.st.none')}`;
      if (o.status === 'reserve') return `${ic} ${t('an.st.reserve')} ${dates(bkDay(o.from), bkDay(o.to))}`.trim();
      const parts = [tOr(`an.st.${o.status}`, statusName(o.status))];
      if (o.from) parts.push(t('an.st.from', { x: atText(o.from) }));
      if (o.to) parts.push(t('an.st.until', { x: atText(o.to) }));
      return `${ic} ${parts.join(' ')}`;
    }
    const srcChips = (list) => (list || []).map((k) => `<span class="an-srcchip is-${esc(k)}">${SRC_ICON[k] || ''} ${esc(t(`an.rs.src.${k}`))}</span>`).join('');
    /** Вариант вопроса о статусе по ключу ответа */
    const statusOpt = (h, key) => (h.kind === 'status' ? (h.status?.options || []).find((o) => o.key === key) || null : null);

    /** Варианты статуса с источниками и «Дальше»: ближайшие брони */
    function statusBlock(sv) {
      const rows = sv.options.map((o) => `<li class="${sv.best === o.key ? 'is-best' : ''}"><span class="an-stl__st">${esc(statusWords(o))}${sv.best === o.key ? ` <small>⭐</small>` : ''}</span>
        <span class="an-stl__src">${o.status === 'none' ? `<small class="muted">${esc(t('an.st.noneWhy'))}</small>` : srcChips(o.srcs)}</span></li>`).join('');
      const next = (sv.next || []).map((n) => `${t('an.st.reserve')} ${dates(n.from, n.to)}${n.client ? ` · ${n.client}` : ''} · ${SRC_ICON[n.src] || ''} ${t(`an.rs.src.${n.src}`)}`);
      return `<ul class="an-stl">${rows}</ul>
        <p class="an-stl__next">📅 <b>${esc(t('an.st.next'))}</b> ${esc(next.length ? next.join('; ') : t('an.st.nextNone'))}</p>`;
    }

    /** Что Аналитик сделал или предлагает — одной строкой */
    function actionText(kind, d) {
      if (kind === 'link') return t('an.do.link', { what: cLine(d.c || {}), req: d.requestId ? reqLine(d.request || { id: d.requestId }) : '' });
      if (kind === 'status' && d.mode === 'service_done') return t('an.do.serviceDone', { car: car(d), at: atText(d.msgAt) });
      if (kind === 'status') {
        return t(d.src === 'group' ? 'an.do.statusGroup' : 'an.do.statusPortal', { car: car(d), portal: statusName(d.portalStatus), ws: statusName(d.wsStatus) });
      }
      if (kind === 'field') {
        const old = oldText(d);
        return t('an.do.field', { car: car(d), field: fieldName(d.field), value: fieldValue(d.field, d.value), from: fromName(d.from) }) + (old ? ` · ${old}` : '');
      }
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
      if (kind === 'status') {
        return { plate: d.plate || '', msg: d.msgId ? String(d.msgId) : '', docs: '', cal: true,
          days: d.mode === 'ws_booking' && d.from ? [bkDay(d.from), bkDay(d.to || d.seen || d.from)] : null };
      }
      if (kind === 'link') {
        const c = d.c || {};
        const ref = String(c.ref || '');
        return { plate: c.plate || '', msg: ref.startsWith('group:') ? ref.slice(6) : '', docs: '', cal: Boolean(c.plate),
          days: c.from ? [String(c.from).slice(0, 10), String(c.to || c.from).slice(0, 10)] : null };
      }
      if (kind === 'field') {
        const froms = d.values ? d.values.map((v) => v.from) : [d.from];
        const docs = froms.map((f) => /^(?:contract|return):(\d+)$/.exec(String(f || ''))).filter(Boolean).map((m) => m[1]);
        // Налог и страховка: сообщение рабочей группы (текст или фото документа)
        const msg = froms.map((f) => /^(?:group|photo):(.+)$/.exec(String(f || ''))).find(Boolean)?.[1] || '';
        return { plate: d.plate || '', msg, docs: docs.join(','), cal: false };
      }
      // Деньги: машина лучшего варианта (календарь аренд), сообщение группы, строки бухгалтера ±1 день
      if (kind === 'pay') {
        const p = d.pay || {};
        const list = d.rentals || d.variants || [];
        const r = d.rental || list.find((x) => x.key === (d.best || d.rentalKey)) || list[0] || {};
        const key = String(p.key || '');
        return { plate: r.plate || '', msg: key.startsWith('g') ? key.slice(1) : '', docs: '', cal: Boolean(r.plate),
          acc: p.day ? { from: addDay(p.day, -1), to: addDay(p.day, 1), kind: 'income' } : null, days: p.day ? [p.day, p.day] : null };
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
          acc: from ? { from, to, kind: 'income' } : null, days: r.fromDay ? [r.fromDay, r.toDay || r.fromDay] : null };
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
        rr();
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
    function evCalendar(base, c, days = null) {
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
      // Списком — только то, что на дни вопроса (±3 дня; без дат — около сегодня), остальное под «ещё N»
      const [a, b] = days || [c.today, c.today];
      const near = (it) => it.from <= addDay(b, 3) && it.to >= addDay(a, -3);
      const all = [...c.portal.map((it) => ({ ...it, who: t('an.ev.portal') })), ...(c.ws || []).map((it) => ({ ...it, who: t('an.ev.ws') }))]
        .sort((x, y) => x.from.localeCompare(y.from));
      const li = (it) => `<li>${SEG_ICON[it.kind] || '•'} <b>${esc(it.who)}:</b> ${esc(statusName(it.kind))} ${esc(`${dShort(it.from)}–${dShort(it.to)}`)}${it.client ? ` · ${esc(it.client)}` : ''}${it.late ? ` · ⚠️ ${esc(t('an.ev.overdue'))}` : ''}</li>`;
      const main = all.filter(near);
      const rest = all.filter((it) => !near(it));
      const lines = main.map(li).join('') + (rest.length
        ? `<li><details class="an-more"><summary>${esc(t('an.ev.more', { n: rest.length }))}</summary><ul class="an-cal__list">${rest.map(li).join('')}</ul></details></li>` : '');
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
      const line = (l) => `<li class="${l.mine ? 'is-mine' : ''}">${l.mine ? '👉 ' : ''}${esc(l.text)}${l.thb !== null && l.thb !== undefined ? ` — <b>${esc(thb(l.thb))}</b>` : ''}</li>`;
      // День — одной строкой: строки этой машины, остальные машины — под «+ ещё N» (нет строк машины — первые две)
      const rows = days.map((x) => {
        const mine = x.lines.filter((l) => l.mine);
        const shown = mine.length ? mine : x.lines.slice(0, 2);
        const rest = x.lines.filter((l) => !shown.includes(l));
        const more = rest.length ? `<li><details class="an-more"><summary>${esc(t('an.ev.accMore', { n: rest.length }))}</summary><ul>${rest.map(line).join('')}</ul></details></li>` : '';
        return `<li><b>${esc(dShort(x.day))}</b><ul>${shown.map(line).join('')}${more}</ul></li>`;
      }).join('');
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
        ${p.cal ? evCalendar(base, x.cal, p.days) : ''}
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
      const msg = st.msg && !st.msg.hyp ? `<p class="md-status${st.msg.error ? ' is-error' : ''}" role="status">${esc(st.msg.text)}</p>` : '';
      const off = d.on ? '' : `<section class="card an-off"><h3>⏸️ ${esc(t('an.off'))}</h3><p>${esc(t('an.offText'))}</p>
        <button type="button" class="btn btn--small" data-an-team>🪪 ${esc(t('an.offOpen'))}</button></section>`;
      const s = d.summary || {};
      const stats = `<section class="card an-sum"><ul class="tm-stats an-stats">
        ${d.dry ? tile(s.planned, `🧪 ${t('an.t.planned')}`, { warn: s.planned > 0 }) : ''}
        ${tile(s.hypotheses, `❓ ${t('an.t.hyps')}`, { warn: s.hypotheses > 0 })}
        ${tile(s.applied24h, `✅ ${t('an.t.done')}`)}
        ${tile(s.undone, `↩ ${t('an.t.undone')}`)}
      </ul>${msg}</section>`;
      // Ниже вопросов — две колонки на компьютере (журнал, вопросы в группе, карточки, правила, настройки)
      return `${off}${stats}${renderDry()}${renderHyps()}<div class="an-grid">${renderJournal()}${renderQuestions()}${renderMissing()}${renderWs()}${renderRules()}${renderSettings()}</div>`;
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

    /* ---------------------------------------- Вывод Аналитика (вариант 2) */

    const SRC_ICON = { group: '💬', portal: '🟦', acc: '📒', doc: '📄', ws: '🟧', req: '📨', fin: '💵', answer: '🗨', note: '✍️' };
    let reasonChain = Promise.resolve();

    /** Вывод по вопросу: грузится по очереди; пока грузится новый — виден прежний */
    function reasonOf(h) {
      const r = st.reason.get(h.id);
      const lang = ctx.lang();
      if (!r || (!r.loading && (r.lang !== lang || Date.now() - r.at > REASON_TTL))) loadReason(h.id, lang, r);
      return st.reason.get(h.id);
    }
    function loadReason(id, lang, prev = null) {
      st.reason.set(id, { data: prev?.data || null, loading: true, lang, at: prev?.at || 0 });
      reasonChain = reasonChain.then(async () => {
        try {
          st.reason.set(id, { data: await api('/analyst/explain', { body: { id, lang } }), lang, at: Date.now() });
        } catch {
          st.reason.set(id, { data: prev?.data || null, failed: true, lang, at: Date.now() });
        }
        if (st.data?.hypotheses.some((h) => h.id === id)) rr();
      });
    }

    const cut = (s, n) => { const v = String(s || '').replace(/\s+/g, ' ').trim(); return v.length > n ? `${v.slice(0, n)}…` : v; };
    const factWhen = (at) => (!at ? '' : String(at).length <= 10 ? dShort(String(at)) : when(at));
    const factSrc = (f) => [`${SRC_ICON[f.src] || '•'} ${tOr(`an.rs.src.${f.src}`, f.src)}`, factWhen(f.at)].filter(Boolean).join(' · ');

    /** Факт словами: что именно записано в источнике */
    function factBody(f) {
      const qt = (s, n = 140) => (s ? `«${cut(s, n)}»` : '');
      const sp = f.from || f.to ? `${dShort(f.from)}–${dShort(f.to)}` : '';
      if (f.k === 'msg' || f.k === 'note') return [f.author, qt(f.text)].filter(Boolean).join(': ');
      if (f.k === 'status') return [statusName(f.status), sp, f.client, f.overdue ? `⚠️ ${t('an.ev.overdue')}` : ''].filter(Boolean).join(' · ');
      if (f.k === 'seg') return [`${SEG_ICON[f.kind] || '•'} ${statusName(f.kind)}`, sp, f.client].filter(Boolean).join(' · ');
      if (f.k === 'req') return [`#${f.reqId}`, f.name, f.model, sp].filter(Boolean).join(' · ');
      if (f.k === 'deal') return cLine(f);
      if (f.k === 'money') return [thb(f.thb), f.who, qt(f.note, 80)].filter(Boolean).join(' · ');
      if (f.k === 'expense') return [thb(f.thb), catName(f.category), f.who, qt(f.note, 80)].filter(Boolean).join(' · ');
      if (f.k === 'sum') return `${srcName(f.sumOf)}: ${thb(f.thb)}`;
      if (f.k === 'value') return `${fieldName(f.field)} = ${fieldValue(f.field, f.value)} (${fromName(f.from)})`;
      if (f.k === 'doc') return t(f.kind === 'return' ? 'an.rs.docReturn' : 'an.rs.docContract', { n: f.number || '—' });
      if (f.k === 'acc') return `${f.mine ? '👉 ' : ''}${qt(f.text, 100)}${f.thb !== null && f.thb !== undefined ? ` — ${thb(f.thb)}` : ''}`;
      return '';
    }

    /** Строка «Почему»/«Против»: слова ИИ (или сам факт) и под ней — источник, время и факт */
    function reasonLine(x, facts) {
      const f = facts.find((y) => y.id === x.fact);
      if (!f) return '';
      const sub = x.text ? `${factSrc(f)} · ${cut(factBody(f), 120)}` : factSrc(f);
      return `<li><span>${esc(x.text || factBody(f))}</span><small class="an-rs__src">${esc(sub)}</small></li>`;
    }

    /** Вопрос, ответы ([ключ, подпись, лучший]), проценты вариантов и суммы — по виду вопроса */
    function hypModel(h) {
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
      } else if (h.kind === 'status' && h.status?.options?.length) {
        // Решение 13.12: спрашиваем не «где верно», а какой статус у техники сейчас
        const sv = h.status;
        q = sv.mode === 'ws_booking' ? t('an.q.wsBook', { car: car(x), dates: dates(bkDay(x.from), bkDay(x.to || x.seen)) }) : t('an.q.statusNow', { car: car(x) });
        opts = sv.options.map((o) => [o.key, statusWords(o), sv.best === o.key]);
        sums = statusBlock(sv);
      } else if (h.kind === 'status') {
        q = t('an.q.status', { car: car(x), portal: statusName(x.portalStatus), ws: statusName(x.wsStatus) });
        opts = [['portal', t('an.q.portal'), x.best === 'portal'], ['ws', t('an.q.ws'), x.best === 'ws']];
      } else if (h.kind === 'field') {
        const renewal = Object.prototype.hasOwnProperty.call(x, 'old');
        q = renewal ? t('an.q.doc', { car: car(x), field: fieldName(x.field), old: x.old ? fieldValue(x.field, x.old) : '—' }) : t('an.q.field', { car: car(x), field: fieldName(x.field) });
        opts = [...(x.values || []).map((v) => [String(v.value), `${fieldValue(x.field, v.value)} — ${fromName(v.from)}${v.note ? ` ${quote(v.note)}` : ''}`, String(x.best) === String(v.value)]),
          ['none', renewal ? t('an.q.docNone') : t('an.q.noneField'), false]];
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
        // Плитки сумм: ⭐ — что Аналитик считает верным, жёлтым — суммы, которые с ней расходятся
        const bestSum = x.best ? srcSum(x, x.best) : null;
        sums = `<ul class="an-mtiles">${MONEY_SRC.map((k) => {
          const v = srcSum(x, k);
          const diff = bestSum !== null && bestSum !== undefined && v !== null && v !== undefined && v !== bestSum;
          return `<li class="${x.best === k ? 'is-best' : ''}${diff ? ' is-diff' : ''}"><span>${esc(srcName(k))}</span><b>${esc(thb(v))}</b>${x.best === k ? `<small>⭐ ${esc(t('an.q.mBest'))}</small>` : ''}</li>`;
        }).join('')}</ul><p class="muted jr-small">${esc(t('an.q.mHint'))}</p>`;
        opts = [...MONEY_SRC.filter((k) => srcSum(x, k) !== null && srcSum(x, k) !== undefined).map((k) => [k, t('an.q.mPick', { src: srcName(k), sum: thb(srcSum(x, k)) }), x.best === k]), ['ok', t('an.q.mOk'), false]];
      }
      const label = (k) => (opts.find((o) => o[0] === k) || [k, k])[1];
      return { q, opts, vars, sums, label };
    }

    /** Что изменится в портале, если ответить «Да» */
    function changeText(h, pick) {
      const x = h.data;
      const nothing = NOTHING.has(pick);
      if (h.kind === 'link') return nothing ? t('an.chg.linkNone') : t('an.chg.link', { req: `#${pick}` });
      if (h.kind === 'merge') return nothing ? t('an.chg.mergeNo') : t('an.chg.merge', { main: `#${x.mainId}` });
      const so = statusOpt(h, pick);
      if (so) return statusChange(so);
      if (h.kind === 'status') return pick === 'ws' ? t('an.chg.statusWs', { status: statusName(x.wsStatus) }) : t('an.chg.statusPortal', { status: statusName(x.portalStatus) });
      if (h.kind === 'field') return nothing ? t('an.chg.fieldNone') : t('an.chg.field', { field: fieldName(x.field), value: fieldValue(x.field, pick) });
      if (h.kind === 'pay') return nothing ? t('an.chg.payNone') : t('an.chg.pay', { rental: rentLine((x.rentals || []).find((r) => r.key === pick) || {}) });
      if (h.kind === 'expense') return nothing ? t('an.chg.expNone') : t('an.chg.expense', { car: car((x.cars || []).find((c) => String(c.vehicleId) === pick) || {}) });
      if (h.kind === 'money') return nothing ? t('an.chg.moneyOk') : t('an.chg.money', { src: srcName(pick), sum: thb(srcSum(x, pick)) });
      return '';
    }

    /** Что сделает «Да» у варианта статуса */
    function statusChange(o) {
      if (o.act === 'portal') return t('an.chg.stPortal');
      if (o.act === 'ws') return t('an.chg.stWs', { status: statusWords(o) });
      if (o.act === 'end_service') return t('an.chg.stEnd', { at: atText(o.from) });
      if (o.act === 'no_booking') return t('an.chg.stNoBook');
      return tOr(`an.chg.stForm.${o.status}`, t('an.chg.stForm.free'));
    }

    const pctClass = (n) => (n >= 90 ? 'is-hi' : n >= 70 ? 'is-mid' : 'is-lo');

    /** «🔎 Аналитик считает …»: вывод, почему, против, другой вариант, что подтвердит, что изменится */
    function reasonHtml(h, m, r) {
      if (!r || (!r.data && r.loading)) return `<div class="an-rs"><p class="muted jr-small">🔎 ${esc(t('an.rs.loading'))}</p></div>`;
      if (!r.data) return `<div class="an-rs"><p class="muted jr-small">${esc(t('an.rs.failed'))}</p></div>`;
      const { reason: x, facts } = r.data;
      const why = (x.why || []).map((w) => reasonLine(w, facts)).join('');
      const against = (x.against || []).map((w) => reasonLine(w, facts)).join('');
      // Заметки и ответы из группы, на которые вывод не сослался, всё равно видны: свои слова не теряются
      const cited = new Set([...(x.why || []), ...(x.against || [])].map((w) => w.fact));
      const own = facts.filter((f) => f.k === 'note' && !cited.has(f.id)).map((f) => reasonLine({ fact: f.id }, facts)).join('');
      const alt = x.alt ? `<p class="an-rs__alt">🔀 <b>${esc(t('an.rs.alt'))}</b> ${esc(m.label(x.alt.pick))} · ${esc(t('an.rs.pct', { n: x.alt.pct }))}${x.alt.text ? `<small>${esc(x.alt.text)}</small>` : ''}</p>` : '';
      const doubt = x.doubt ? `<p class="an-rs__doubt">⚠ <b>${esc(t('an.rs.doubt'))}</b> ${x.doubt !== '—' ? esc(x.doubt) : ''}${x.aiPick ? ` <small>${esc(t('an.rs.aiPick', { x: m.label(x.aiPick) }))}</small>` : ''}</p>` : '';
      const c = r.data.checked;
      const checked = c ? `<p class="an-rs__note">🔍 ${esc(t(c.changed ? 'an.rs.changed' : c.changed === false ? 'an.rs.same' : 'an.rs.newFact', { at: when(c.at) }))}</p>` : '';
      const asked = r.data.asked ? `<p class="an-rs__note">💬 ${esc(t('an.rs.asked', { at: when(r.data.asked.at) }))}</p>` : '';
      const by = x.by === 'ai' ? `🤖 ${t('an.rs.byAi')}` : `📐 ${t(x.aiError ? 'an.rs.byRulesOff' : 'an.rs.byRules')}`;
      return `<div class="an-rs${x.doubt ? ' is-doubt' : ''}">
        <p class="an-rs__head">🔎 <b>${esc(t('an.rs.think'))}</b> ${esc(m.label(x.pick))} <span class="an-rs__pct ${pctClass(x.pct)}">${esc(t('an.rs.pct', { n: x.pct }))}</span></p>
        ${x.aiPick || h.data.aiPick ? `<p class="an-rs__both">📐 ${esc(t('an.rs.byRule', { x: m.label(x.pick) }))} · 🤖 ${esc(t('an.rs.byAiPick', { x: m.label(x.aiPick || h.data.aiPick) }))}</p>` : ''}
        ${x.text ? `<p class="an-rs__text">${esc(x.text)}</p>` : ''}
        ${doubt}
        ${why ? `<p class="an-rs__h">✔ ${esc(t('an.rs.why'))}</p><ul class="an-rs__list is-why">${why}</ul>` : ''}
        ${against ? `<p class="an-rs__h">✖ ${esc(t('an.rs.against'))}</p><ul class="an-rs__list is-against">${against}</ul>` : ''}
        ${own ? `<p class="an-rs__h">📝 ${esc(t('an.rs.notes'))}</p><ul class="an-rs__list is-note">${own}</ul>` : ''}
        ${alt}
        ${x.confirm ? `<p class="an-rs__confirm">🔎 <b>${esc(t('an.rs.confirm'))}</b> ${esc(x.confirm)}</p>` : ''}
        <p class="an-rs__chg">✏️ <b>${esc(t('an.rs.change'))}</b> ${esc(changeText(h, x.pick))}</p>
        ${checked}${asked}
        <p class="an-rs__by muted">${esc(by)}${r.data.deep ? ` · 🔭 ${esc(t('an.rs.deepOn'))}` : ''}${r.loading ? ` · ${esc(t('an.rs.updating'))}` : ''}</p>
      </div>`;
    }

    /** «🔍 Проверь ещё»: глубже, вопрос в группе или своими словами */
    function checkPanel(h, r) {
      const id = String(h.id);
      const dis = st.busy ? ' disabled' : '';
      const deep = r?.data?.deep;
      return `<div class="an-rs__panel">
        <p class="an-rs__h">🔍 ${esc(t('an.rs.checkHow'))}</p>
        <div class="an-btns">
          <button type="button" class="btn btn--small" data-an-check="${id}" data-how="deep"${dis || (deep ? ' disabled' : '')}>🔭 ${esc(t(deep ? 'an.rs.deepDone' : 'an.rs.deep'))}</button>
          <button type="button" class="btn btn--small" data-an-check="${id}" data-how="group"${dis}>💬 ${esc(t('an.rs.group'))}</button>
        </div>
        <label class="mk-label" for="an-note-${id}">✍️ ${esc(t('an.rs.note'))}</label>
        <textarea id="an-note-${id}" rows="2" maxlength="500" data-an-keep="note:${id}" placeholder="${esc(t('an.rs.notePh'))}">${kept(`note:${id}`)}</textarea>
        <div class="an-btns"><button type="button" class="btn btn--small" data-an-check="${id}" data-how="note"${dis}>${esc(t('an.rs.noteSave'))}</button></div>
      </div>`;
    }

    /** «✋ Нет, по-другому»: что не так и какой ответ верный */
    function noPanel(h, m, pick) {
      const id = String(h.id);
      const dis = st.busy ? ' disabled' : '';
      const sel = st.noWhy.get(h.id) || '';
      const chips = NO_WHY.map((k) => `<button type="button" class="an-chip${sel === k ? ' is-on' : ''}" data-an-nor="${id}" data-why="${k}" aria-pressed="${sel === k}">${esc(t(`an.no.${k}`))}</button>`).join('');
      const other = m.opts.filter((o) => o[0] !== pick).map(([a, label]) => `<button type="button" class="btn btn--small" ${statusOpt(h, a)?.act === 'form' ? 'data-an-form' : 'data-an-decide'}="${id}" data-an-answer="${esc(a)}" data-an-no="1"${dis}>${esc(label)}</button>`).join('')
        // Статус не из списка — обычное окно «Сменить статус»
        + (h.kind === 'status' && (h.status?.vehicleId || h.data.vehicleId) ? `<button type="button" class="btn btn--small" data-an-otherst="${id}"${dis}>✏️ ${esc(t('an.st.other'))}</button>` : '');
      return `<div class="an-rs__panel">
        <p class="an-rs__h">✋ ${esc(t('an.no.what'))}</p>
        <div class="an-chips">${chips}</div>
        <input type="text" maxlength="200" data-an-keep="why:${id}" placeholder="${esc(t('an.no.whyPh'))}" value="${kept(`why:${id}`)}">
        <p class="an-rs__h">${esc(t('an.no.how'))}</p>
        <div class="an-btns">${other}</div>
      </div>`;
    }

    /** Карточка вопроса: слева — вывод и ответ, справа — «Основание» (компьютер — раскрыто, телефон — свёрнуто) */
    function hypCard(h) {
      const m = hypModel(h);
      const r = reasonOf(h);
      const best = m.opts.find((o) => o[2]) || m.opts[0] || [''];
      const pick = r?.data?.reason?.pick && m.opts.some((o) => o[0] === r.data.reason.pick) ? r.data.reason.pick : best[0];
      const id = String(h.id);
      const dis = st.busy ? ' disabled' : '';
      const varList = m.vars.length ? `<ul class="an-vars">${m.vars.map((v) => `<li><b class="an-vars__pct">${esc(String(v.pct ?? 0))}%</b> <span>${esc(v.text)}${v.sub ? `<small class="muted">${esc(v.sub)}</small>` : ''}</span></li>`).join('')}</ul>` : '';
      const so = statusOpt(h, pick);
      const yesOk = NOTHING.has(pick) || (h.kind === 'status' && (pick === 'portal' || so?.act === 'portal' || so?.act === 'no_booking'));
      const yesForm = so?.act === 'form';
      const checkOpen = st.check.has(h.id);
      const noOpen = st.no.has(h.id);
      const acts = `<div class="an-btns an-rs__acts">
        <button type="button" class="btn btn--small btn--primary" ${yesForm ? 'data-an-form' : 'data-an-decide'}="${id}" data-an-answer="${esc(pick)}" title="${esc(m.label(pick))}"${dis}>✅ ${esc(t(yesForm ? 'an.rs.yesForm' : yesOk ? 'an.rs.yesOk' : 'an.rs.yes'))}</button>
        <button type="button" class="btn btn--small${checkOpen ? ' is-on' : ''}" data-an-checkopen="${id}" aria-expanded="${checkOpen}"${dis}>🔍 ${esc(t('an.rs.check'))}</button>
        <button type="button" class="btn btn--small${noOpen ? ' is-on' : ''}" data-an-noopen="${id}" aria-expanded="${noOpen}"${dis}>✋ ${esc(t('an.rs.no'))}</button>
      </div>`;
      const hasEv = (() => { const p = evParams(h.kind, h.data); return Boolean(p && (p.plate || p.msg || p.docs || p.acc)); })();
      const evOpen = st.hypEv.has(h.id) ? st.hypEv.get(h.id) : wide();
      const side = hasEv ? `<div class="an-hyp__side">
          <button type="button" class="an-link an-why" data-an-hypev="${id}" aria-expanded="${evOpen}">${evOpen ? '▴' : '▸'} ${esc(t('an.ev.why'))}</button>
          ${evOpen ? evBlock(h.kind, h.data) : ''}
        </div>` : '';
      return `<li class="an-hyp">
        <p class="an-hyp__q"><span class="an-item__icon">${HYP_ICON[h.kind] || '❓'}</span> ${esc(m.q)}</p>
        <p class="muted jr-small">${esc(ruleName(h.rule))} · ${esc(when(h.at))}</p>
        <div class="an-hyp__cols${side ? '' : ' is-one'}">
          <div class="an-hyp__main">
            ${reasonHtml(h, m, r)}
            ${varList}${m.sums}
            ${acts}
            ${st.msg?.hyp === h.id ? `<p class="md-status${st.msg.error ? ' is-error' : ''}" role="status">${esc(st.msg.text)}</p>` : ''}
            ${checkOpen ? checkPanel(h, r) : ''}
            ${noOpen ? noPanel(h, m, pick) : ''}
          </div>
          ${side}
        </div>
      </li>`;
    }

    /** Гипотезы: Аналитик не уверен — спрашивает */
    function renderHyps() {
      const d = st.data;
      const money = d.hypotheses.filter((h) => MONEY_HYP.has(h.kind));
      const data = d.hypotheses.filter((h) => !MONEY_HYP.has(h.kind));
      const tab = st.hypTab || (data.length || !money.length ? 'data' : 'money');
      const shown = tab === 'money' ? money : data;
      const list = shown.map(hypCard).join('');
      const tabs = `<div class="chips an-hyptabs" role="group" aria-label="${esc(t('an.hypsTitle'))}">
        ${[['data', `🚗 ${t('an.ht.data')}`, data.length], ['money', `💰 ${t('an.ht.money')}`, money.length]].map(([k, l, n]) => `<button type="button" class="chip" data-an-hyptab="${k}" aria-pressed="${tab === k}">${esc(l)} <b>${n}</b></button>`).join('')}
      </div>`;
      const decided = d.decided.length ? `<details class="an-more"><summary>${esc(t('an.decided', { n: d.decided.length }))}</summary>
        <ul class="an-list">${d.decided.map((h) => `<li class="an-item"><span class="an-item__icon">${h.state === 'yes' ? '✅' : '✖️'}</span>
          <span class="an-item__text">${esc(t(`an.hk.${h.kind}`))}: ${esc(answerText(h))}${h.data?.task ? ` · 📨 ${esc(t('an.q.task', { n: h.data.task }))}` : ''}
          ${h.reason ? `<small>✋ ${esc(h.reason)}</small>` : ''}
          <small class="muted"> · ${esc(h.decidedBy || '')} · ${esc(when(h.decidedAt))}</small></span></li>`).join('')}</ul></details>` : '';
      return `<section class="card an-hyps">
        <h3>❓ ${esc(t('an.hypsTitle'))}</h3>
        <p class="muted jr-small">${esc(t('an.hypsLead'))}</p>
        ${tabs}
        ${list ? `<ul class="an-list an-list--hyps">${list}</ul>` : `<p class="muted">${esc(t(d.hypotheses.length ? 'an.ht.empty' : 'an.hypsNone'))}</p>`}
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
      if (h.kind === 'status') {
        // Старые ответы «portal» / «ws»; новые — статус словами (окно портала — с пометкой)
        const what = a === 'portal' ? t('an.q.portal') : a === 'ws' ? t('an.q.ws') : a === 'none' ? `${ST_ICON.none} ${t('an.st.none')}` : `${ST_ICON[a] || ''} ${tOr(`an.st.${a}`, statusName(a))}`;
        return `${car(x)}: ${what}${x.applied?.form ? ` · ${t('an.st.viaForm')}` : ''}`;
      }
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

    /** Короткое «Почему» у того, что Аналитик сделал сам: по правилу, без ИИ */
    function autoWhy(a) {
      const d = a.data || {};
      if (a.kind === 'link') return d.why?.length ? t('an.rs.auto.match', { list: whyText(d.why) }) : '';
      if (a.kind === 'status' && d.mode === 'service_done') return t('an.rs.auto.svcDone', { text: quote(d.text) });
      if (a.kind === 'status') return t(d.src === 'group' ? 'an.rs.auto.group' : 'an.rs.auto.portal');
      if (a.kind === 'field') return d.from ? t('an.rs.auto.from', { from: fromName(d.from) }) : '';
      const list = d.why || d.rental?.why;
      return list?.length ? t('an.rs.auto.match', { list: whyText(list) }) : '';
    }

    /** Журнал: что сделал сам, с «Отменить» */
    function renderJournal() {
      const d = st.data;
      const all = d.journal;
      const shown = st.journalAll ? all : all.slice(0, 15);
      const verdict = (a) => (a.state === 'undone' && a.data?.selfUndo ? `↩ ${t(`an.self.${a.data.selfUndo}`)}`
        : a.state === 'undone' ? `↩ ${t('an.undoneBy', { name: a.undoneBy || '—' })}` : a.verdict === 'ok' ? `✅ ${t('an.v.ok')}` : a.verdict === 'wrong' ? `❌ ${t('an.v.wrong')}` : `⏳ ${t('an.v.wait')}`);
      const rows = shown.map((a) => {
        const open = st.planEv.has(a.id);
        const can = Boolean(evParams(a.kind, a.data));
        const why = autoWhy(a);
        return `<li class="an-item${a.state === 'undone' ? ' is-undone' : ''}"><span class="an-item__icon">${KIND_ICON[a.kind] || '•'}</span>
        <span class="an-item__text">${esc(actionText(a.kind, a.data))}
          ${why ? `<small class="an-item__why">🔎 ${esc(why)}</small>` : ''}
          <small class="muted"> · ${esc(when(a.appliedAt || a.at))} · ${esc(ruleName(a.rule))} ${conf(a.confidence)} · ${esc(verdict(a))}</small></span>
        ${can ? `<button type="button" class="an-link an-why" data-an-why="${esc(String(a.id))}" aria-expanded="${open}">${open ? '▴' : '▸'} ${esc(t('an.ev.why'))}</button>` : ''}
        ${a.state === 'applied' ? `<button type="button" class="btn btn--small" data-an-undo="${esc(String(a.id))}"${st.busy ? ' disabled' : ''}>↩ ${esc(t('an.undo'))}</button>` : ''}
        ${open ? `<div class="an-item__ev">${evBlock(a.kind, a.data)}</div>` : ''}
      </li>`;
      }).join('');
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

    const ERR = { gone: 'an.err.gone', already_decided: 'an.err.decided', bad_threshold: 'an.err.threshold', analyst_off: 'an.err.off', not_applied: 'an.err.gone',
      questions_off: 'an.err.questionsOff', no_group: 'an.err.noGroup', empty: 'an.err.empty', bad_how: 'an.err.other' };
    async function act(key, path, body, okText, onOk = null) {
      st.busy = key;
      st.msg = null;
      rr();
      try {
        const r = await api(path, { body: body || {} });
        if (onOk) onOk(r);
        // Ответ из окна «Обзора» — окно закрывается, «Обзор» обновляется
        if (key === 'decide') modalAnswered(body.id);
        st.msg = { text: typeof okText === 'function' ? okText(r) : okText };
        st.ev.clear();
        await load();
      } catch (err) {
        const code = err?.code || err?.message || '';
        st.msg = { error: true, text: t(ERR[code] || 'an.err.other'), hyp: key === 'decide' ? body.id : null };
      }
      st.busy = '';
      rr();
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
        const id = Number(dec.dataset.anDecide);
        const body = { id, answer: dec.dataset.anAnswer };
        // «Нет, по-другому»: причина — выбранная кнопка и свои слова
        if (dec.dataset.anNo) {
          const k = st.noWhy.get(id);
          const own = String(document.querySelector(`[data-an-keep="why:${id}"]`)?.value || '').trim();
          body.reason = [k ? t(`an.no.${k}`) : '', own].filter(Boolean).join(': ');
        }
        act('decide', '/analyst/decide', body, t('an.decidedOk'), () => { st.no.delete(id); st.check.delete(id); st.noWhy.delete(id); st.keep.delete(`why:${id}`); st.keep.delete(`note:${id}`); st.reason.delete(id); });
        return true;
      }
      const htab = el.closest('[data-an-hyptab]');
      if (htab) { st.hypTab = htab.dataset.anHyptab; rr(); return true; }
      const frm = el.closest('[data-an-form]');
      if (frm) { openForm(Number(frm.dataset.anForm), frm.dataset.anAnswer); return true; }
      const ost = el.closest('[data-an-otherst]');
      if (ost) { openForm(Number(ost.dataset.anOtherst), null); return true; }
      const chk = el.closest('[data-an-checkopen]');
      if (chk) {
        const id = Number(chk.dataset.anCheckopen);
        if (st.check.has(id)) st.check.delete(id); else { st.check.add(id); st.no.delete(id); }
        rr();
        return true;
      }
      const noo = el.closest('[data-an-noopen]');
      if (noo) {
        const id = Number(noo.dataset.anNoopen);
        if (st.no.has(id)) st.no.delete(id); else { st.no.add(id); st.check.delete(id); }
        rr();
        return true;
      }
      const nor = el.closest('[data-an-nor]');
      if (nor) {
        const id = Number(nor.dataset.anNor);
        if (st.noWhy.get(id) === nor.dataset.why) st.noWhy.delete(id); else st.noWhy.set(id, nor.dataset.why);
        rr();
        return true;
      }
      const more = el.closest('[data-an-check]');
      if (more) {
        checkMore(Number(more.dataset.anCheck), more.dataset.how);
        return true;
      }
      const hev = el.closest('[data-an-hypev]');
      if (hev) {
        const id = Number(hev.dataset.anHypev);
        st.hypEv.set(id, !(st.hypEv.has(id) ? st.hypEv.get(id) : wide()));
        rr();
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
      if (el.closest('[data-an-all]')) { st.journalAll = true; rr(); return true; }
      const miss = el.closest('[data-an-miss]');
      if (miss) {
        const f = miss.dataset.anMiss;
        if (st.open.has(f)) st.open.delete(f); else st.open.add(f);
        rr();
        return true;
      }
      const why = el.closest('[data-an-why]');
      if (why) {
        const id = Number(why.dataset.anWhy);
        if (st.planEv.has(id)) st.planEv.delete(id); else st.planEv.add(id);
        rr();
        return true;
      }
      const cal = el.closest('[data-an-cal]');
      if (cal) {
        if (cal.dataset.anCalTo) st.evFrom.set(cal.dataset.anCal, cal.dataset.anCalTo); else st.evFrom.delete(cal.dataset.anCal);
        rr();
        return true;
      }
      const msg = el.closest('[data-an-msg]');
      if (msg) {
        const id = msg.dataset.anMsg;
        if (st.msgOpen.has(id)) st.msgOpen.delete(id); else st.msgOpen.add(id);
        rr();
        return true;
      }
      const pdf = el.closest('[data-an-pdf]');
      if (pdf) { ctx.openFile(`/docs/pdf?id=${pdf.dataset.anPdf}`); return true; }
      const c = el.closest('[data-an-car]');
      if (c) { ctx.openVehicle(c.dataset.anCar); return true; }
      if (el.closest('[data-an-team]')) { ctx.openTeamMember('ai:analyst'); return true; }
      return false;
    }

    /* ------------------------------------- «Да» = окно портала (выдача, бронь, смена статуса) */

    // Бронь открывается окном «＋ Операция»: сохранили — staff.js зовёт formSaved, закрыли — formClosed
    let pendingForm = null;

    /** Ответ «из окна»: портал уже поменял человек, Аналитик записывает ответ и учится */
    function formDone(id, answer) {
      act('decide', '/analyst/decide', { id, answer, formDone: true }, t('an.st.formOk'), () => { st.no.delete(id); st.check.delete(id); st.reason.delete(id); });
    }

    /**
     * Статуса нет в портале — открыть обычное окно с машиной и датами (клиента Аналитик не придумывает).
     * answer null — «Другой статус…»: окно «Сменить статус», ответ — то, что выбрали в окне
     */
    function openForm(id, answer) {
      const h = (st.data?.hypotheses || []).find((x) => x.id === id);
      if (!h) return;
      const x = h.data;
      const o = answer ? statusOpt(h, answer) : null;
      const vid = Number(h.status?.vehicleId || x.vehicleId) || null;
      const fail = () => { st.msg = { error: true, text: t('an.st.noCar'), hyp: id }; rr(); };
      if (!vid) { fail(); return; }
      st.msg = null;
      if (o?.status === 'reserve') {
        pendingForm = { id, answer, at: Date.now() };
        ctx.openBooking({ vehicleId: vid, bookFrom: bkDay(o.from) || undefined, bookTo: bkDay(o.to) || undefined });
        return;
      }
      const kind = o?.status || x.portalStatus || 'free';
      const pre = {};
      if (o?.status === 'rent') {
        if (o.to) pre.to = bkDay(o.to);
        // Выдали раньше — «Когда фактически выдали» (время по Бангкоку)
        if (o.from && String(o.from).length > 10) pre.issuedAt = new Date(Date.parse(o.from) + BKK_MS).toISOString().slice(0, 16);
      } else if (o?.status === 'service' && o.to) pre.to = bkDay(o.to);
      if (x.mode === 'ws_booking' || x.msgId) pre.note = t('an.st.formNote');
      const ok = ctx.openStatus(vid, kind, pre, (r) => formDone(id, answer || r?.kind || kind));
      if (ok === false) fail();
    }

    /** Окно «＋ Операция» сохранено: если его открыл Аналитик (бронь) — записать ответ */
    function formSaved() {
      const p = pendingForm;
      pendingForm = null;
      if (p && Date.now() - p.at < 60 * 60000) formDone(p.id, p.answer);
    }
    const formClosed = () => { pendingForm = null; };

    /** «Проверь ещё»: deep — глубже, group — вопрос в рабочей группе, note — своими словами */
    async function checkMore(id, how) {
      const text = how === 'note' ? String(document.querySelector(`[data-an-keep="note:${id}"]`)?.value || '').trim() : '';
      if (how === 'note' && !text) { st.msg = { error: true, text: t('an.err.empty'), hyp: id }; rr(); return; }
      st.busy = `check:${id}`;
      st.msg = null;
      rr();
      try {
        const data = await api('/analyst/check', { body: { id, how, text, lang: ctx.lang() } });
        st.reason.set(id, { data, lang: ctx.lang(), at: Date.now() });
        st.check.delete(id);
        if (how === 'note') st.keep.delete(`note:${id}`);
        const q = data.queued;
        st.msg = { hyp: id, text: how === 'group'
          ? t(q?.already ? 'an.rs.already' : q?.dry ? 'an.rs.queuedDry' : q && !q.workTime ? 'an.rs.queuedLater' : q?.pauseUntil ? 'an.rs.queuedPause' : 'an.rs.queued', { at: q?.pauseUntil ? when(q.pauseUntil) : '' })
          : t(data.checked?.changed ? 'an.rs.changedMsg' : 'an.rs.sameMsg') };
      } catch (err) {
        const code = err?.code || err?.message || '';
        st.msg = { error: true, text: t(ERR[code] || 'an.err.other'), hyp: id };
      }
      st.busy = '';
      rr();
    }

    /* ------------------- Окно из «Обзора» (решение 13.12, вариант Б): карточка вопроса поверх страницы */

    // modal — { id, title, detail, changed }: вопрос Аналитика и предупреждение «Обзора», к которому он относится
    let modal = null;
    function modalEl() {
      let dlg = document.getElementById('an-modal');
      if (dlg) return dlg;
      dlg = document.createElement('dialog');
      dlg.id = 'an-modal';
      dlg.className = 'sheet an-modal';
      dlg.addEventListener('close', () => {
        const was = modal;
        modal = null;
        if (was?.changed) ctx.afterModal?.();
      });
      dlg.addEventListener('click', (event) => {
        // Кнопки карточки — здесь; дальше клик не идёт (иначе вкладка «Аналитик» ответила бы второй раз)
        event.stopPropagation();
        if (event.target.closest('[data-an-mclose]')) { dlg.close(); return; }
        if (event.target.closest('[data-an-mtab]')) { dlg.close(); ctx.openTab?.(); return; }
        onClick(event);
      });
      document.body.appendChild(dlg);
      return dlg;
    }
    function renderModal() {
      const dlg = document.getElementById('an-modal');
      if (!dlg || !modal) return;
      const h = st.data?.hypotheses.find((x) => x.id === modal.id);
      const body = !st.data ? `<p class="empty">${esc(t(st.failed ? 'app.loadFailed' : 'app.loading'))}</p>`
        : h ? `<ul class="an-list an-list--hyps">${hypCard(h)}</ul>`
        : `<p class="ok-line">${esc(t('an.m.gone'))}</p>`;
      const top = dlg.scrollTop;
      dlg.innerHTML = `<div class="sheet__body an-m">
        <div class="sheet__head"><h2>🔎 ${esc(t('an.m.title'))}</h2><button type="button" class="icon-btn icon-btn--plain" data-an-mclose aria-label="${esc(t('vh.close'))}">×</button></div>
        <p class="an-m__warn"><b>⚠ ${esc(t('an.m.warn'))}:</b> ${esc(modal.title || '')}${modal.detail ? `<small class="muted">${esc(modal.detail)}</small>` : ''}</p>
        ${body}
        <button type="button" class="an-link an-m__tab" data-an-mtab>🔎 ${esc(t('an.m.tab'))} ›</button>
      </div>`;
      dlg.scrollTop = top;
    }
    /** Открыть вопрос Аналитика окном (из «Обзора» или окна ⚠) */
    async function openCard(id, problem = {}) {
      modal = { id: Number(id), title: problem.title || '', detail: problem.detail || '', changed: false };
      st.msg = null;
      const dlg = modalEl();
      renderModal();
      if (!dlg.open) dlg.showModal();
      if (!st.data || !st.data.hypotheses.some((x) => x.id === modal.id)) await load();
      else renderModal();
    }
    /** Ответ дан — окно закрывается, «Обзор» обновляется */
    function modalAnswered(id) {
      if (!modal || modal.id !== Number(id)) return;
      modal.changed = true;
      document.getElementById('an-modal')?.close();
    }

    // Пока что-то раскрыто или идёт действие — фоновое обновление вкладку не перерисовывает
    const canRefresh = () => !st.loading && !st.busy && st.open.size === 0 && !st.journalAll && st.planEv.size === 0 && st.msgOpen.size === 0
      && st.check.size === 0 && st.no.size === 0;

    return { load, render, onClick, canRefresh, formSaved, formClosed, openCard };
  }

  window.STAFF_ANALYST = { create };
})();
