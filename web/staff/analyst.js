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
  const KIND_ICON = { link: '🔗', status: '✅', field: '✍️', merge: '🧩', pay: '💰', expense: '🧾', money: '⚖️', fleet: '🚗', obs: '👁', act: '🛠', cash: '💵', wsimport: '📥', bookans: '📅', invpay: '📈' };
  // Действие по сообщению группы — значок по виду (ремонт, сервис, поломка, доставка, агент)
  const ACT_ICON = { repair_until: '🔧', repair_done: '✅', service_book: '📗', breakdown: '🆘', delivery: '🚚', repair_overlap: '🔧', agent: '🤝' };
  // Вопрос ещё не решён — значок вопроса (✅ выглядел как «уже сделано»)
  const HYP_ICON = { link: '🔗', status: '❓', field: '✍️', merge: '🧩', pay: '💰', expense: '🧾', money: '⚖️', fleet: '🚗', obs: '👁', act: '🛠', cash: '💵', wsimport: '📥', bookans: '📅', invpay: '📈' };
  const iconOf = (map, kind, d) => (kind === 'act' && ACT_ICON[d?.mode]) || (kind === 'field' && d?.photo ? '📷' : '') || map[kind] || (map === HYP_ICON ? '❓' : '•');
  const MONEY_SRC = ['contract', 'group', 'portal', 'acc'];
  const SEG_ICON = { rent: '🔑', reserve: '📅', service: '🔧' };
  const DAY_MS = 86400000;
  const CAL_SHIFT = 14;
  const Q_ICON = { queued: '🕒', asked: '❓', answered: '✅', unclear: '🤔', expired: '⌛', escalated: '📨' };
  // Вопрос о статусе — варианты словами: значок статуса и источники, которые за него
  const ST_ICON = { free: '✅', service: '🔧', rent: '🔑', reserve: '📅', none: '🚫', r_none: '🚫', two: '📅📅', b_done: '✔️', b_keep: '📅', b_other: '🔀', b_none: '❌', b_noshow: '🚫', b_moved: '➡️', b_swap: '🔀', b_twin: '🧩', b_both: '📅📅', b_to: '➡️', b_combo: '🔀', b_pick: '✏️', b_back: '↩️', b_cancel: '❌' };
  // Вопросы о броне: даты разные (портал, Автопрокат, группа), бронь пересекается с арендой или другой бронью
  const BOOK_MODES = new Set(['booking_dates', 'book_overlap']);
  const SRC_ICON = { group: '💬', portal: '🟦', ws: '🟧', money: '💰' };
  const BKK_MS = 7 * 3600000;

  function create(ctx) {
    const { api, t, esc } = ctx;
    // ev — «основание» с сервера (ключ: машина|сообщение|документы|первый день календаря);
    // evFrom — куда пролистан календарь; msgOpen — раскрытые сообщения
    // reason — вывод Аналитика по вопросу (id → { data, loading, failed, at }); hypEv — «Основание» вопроса
    // раскрыто/свёрнуто вручную (иначе: компьютер — раскрыто, телефон — свёрнуто); check/no — открытые панели
    // «Проверь ещё» и «Нет, по-другому»; noWhy — выбранная причина; keep — набранный текст (переживает перерисовку)
    // col — выбранная плитка (телефон: какая колонка видна; компьютер: подсвечена); fam — «Все / Статусы и данные / Финансы»;
    // colAll — колонки, раскрытые целиком; jAll — весь журнал; extraOpen — раскрыт блок «⚙ Настройки…»; scrollTo — куда прокрутить
    const st = { data: null, loading: false, failed: false, busy: '', msg: null, open: new Set(),
      col: null, fam: 'all', colAll: new Set(), jAll: false, extraOpen: false, scrollTo: null,
      ev: new Map(), evFrom: new Map(), calLeft: new Map(), msgOpen: new Set(),
      reason: new Map(), hypEv: new Map(), check: new Set(), no: new Set(), noWhy: new Map(), keep: new Map() };
    // Финансовые вопросы и действия — фильтр «💰 Финансы»
    const MONEY_HYP = new Set(['pay', 'expense', 'money', 'cash', 'twin', 'invpay', 'replaced']);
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
      if (st.scrollTo) { const k = st.scrollTo; st.scrollTo = null; scrollToCol(k); }
    }
    /** Компьютер: все колонки видны — прокрутить к нужной; телефон: показана только она */
    function scrollToCol(k) {
      requestAnimationFrame(() => document.querySelector(`[data-an-colbox="${k}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    }
    /** Открыть вкладку на нужной колонке (из «Обзора») */
    function show(col) {
      st.col = [...COLS, 'log'].includes(col) ? col : null;
      st.scrollTo = st.col;
    }

    /* ---------------------------------------------------------- Помощники */

    const tOr = (key, fallback, vars) => { const v = t(key, vars); return v === key ? fallback : v; };
    const num = (n) => Number(n || 0).toLocaleString(ctx.locale());
    const day = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '…');
    const dates = (from, to) => (from || to ? `${day(from)}–${day(to)}` : '');
    const when = (iso) => (iso ? new Date(iso).toLocaleString(ctx.locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' }) : '');
    /** Коротко для карточки доски: сегодня — только время, раньше — только дата */
    const whenShort = (iso) => {
      if (!iso) return '';
      const day = (x) => new Date(x).toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
      return day(iso) === day(Date.now())
        ? new Date(iso).toLocaleTimeString(ctx.locale(), { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' })
        : new Date(iso).toLocaleDateString(ctx.locale(), { day: 'numeric', month: 'short', timeZone: 'Asia/Bangkok' });
    };
    const statusName = (s) => (s ? tOr(`status.${s}`, s) : '—');
    const fieldName = (f) => tOr(`an.f.${f}`, f);
    const ruleName = (r) => tOr(`an.r.${r}`, r);
    const car = (d) => [d.model, d.plate ? `#${d.plate}` : ''].filter(Boolean).join(' ');
    // Машина «Парка» или Автопроката: без госномера — с пометкой
    const plateCar = (d) => [d.model, d.plate ? `#${d.plate}` : t('an.fl.noPlate')].filter(Boolean).join(' ');
    const FL_TYPE = { scooter: '🛵', motorcycle: '🏍', car: '🚗' };
    /** Ответ на вопрос о карточке — словами */
    function fleetOpt(x, k) {
      const key = String(k || '');
      if (key.startsWith('same:')) {
        const sm = (x.similar || []).find((y) => y.key === key) || {};
        return t(x.mode === 'nows' ? 'an.fl.sameWs' : 'an.fl.samePortal', { car: plateCar(sm) });
      }
      if (key === 'add') return t('an.fl.add', { type: FL_TYPE[x.card?.type] || '', model: x.card?.clientModel || x.model || '' });
      if (key === 'change') return t('an.fl.change', { plate: `#${x.newPlate || '?'}` });
      return tOr(`an.fl.${key}`, key);
    }
    /** Что Аналитик нашёл о машине: группа, портал, Автопрокат, похожие */
    function fleetBlock(x) {
      const li = [];
      const m = x.msgs || {};
      li.push(`💬 ${t('an.fl.msgs', { n30: m.n30 || 0, n90: m.n90 || 0 })}${m.by === 'model' ? ` ${t('an.fl.byModel')}` : ''}${m.lastAt ? ` · ${t('an.fl.last', { at: when(m.lastAt) })}` : ''}`);
      if (x.portal) li.push(`🟦 ${t('an.fl.events', { n: x.portal.n90 || 0 })}${x.portal.last ? ` · ${t('an.fl.last', { at: when(x.portal.last.at) })}` : ''}`);
      if (x.mode === 'nosheet') li.push(`🟧 ${x.wsBusy?.length ? t('an.fl.wsBusy', { list: x.wsBusy.map((b) => `${SEG_ICON[b.kind] || '•'} ${dShort(b.from)}–${dShort(b.to)}`).join(', ') }) : t('an.fl.wsFree')}`);
      if (x.portalStatus) li.push(`🟦 ${t('an.fl.portalNow', { st: statusName(x.portalStatus) })}`);
      for (const sm of x.similar || []) li.push(`🔁 ${t('an.fl.simF', { car: plateCar(sm) })}${sm.typo ? ` · ${t('an.fl.typo')}` : ''}`);
      if (x.twins?.length) li.push(`👯 ${t('an.fl.twins', { list: x.twins.map((p) => `#${p}`).join(', ') })}`);
      if (x.said) li.push(`🗣 ${t('an.fl.said', { portal: x.model, p: x.said.portal, ws: x.wsModel, w: x.said.ws })}`);
      if (x.mode === 'plate') li.push(`🔁 ${t('an.fl.newPlate', { plate: `#${x.newPlate || '?'}`, list: whyWords(x.why) })}`);
      return `<ul class="an-flist">${li.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`;
    }
    /** Что совпало у машины с отчётом: «та же модель, даты сходятся с арендой» */
    const whyWords = (list) => [].concat(list || []).map((k) => tOr(`an.fl.why.${k}`, k)).join(', ') || '—';
    /**
     * Запись Наблюдателя словами: «Выдача · #4077 · 10.12–19.12», замена — «#1 → #2». diff — чем записи
     * отличаются: суммы, пробег и топливо показываем, только если дело в них («Аренда 3 560 ฿»)
     */
    function recText(r, diff = []) {
      if (!r) return '—';
      const back = r.kind === 'return' || r.kind === 'pickup_task';
      const sum = (m) => (m.currency && m.currency !== 'THB' ? `${num(m.amount)} ${m.currency}` : thb(m.amount));
      const more = [['rent', 'jr.money.rent'], ['deposit', back ? 'jr.money.returned' : 'jr.money.deposit'], ['delivery', back ? 'jr.money.pickup_fee' : 'jr.money.delivery']]
        .filter(([k]) => (diff || []).includes(k) && r[k]).map(([k, label]) => `${t(label)} ${sum(r[k])}`);
      if ((diff || []).includes('km') && r.km) more.push(`${t('an.f.mileage')} ${num(r.km)}`);
      if ((diff || []).includes('fuel') && r.fuel !== null && r.fuel !== undefined) more.push(`${t('jr.money.fuel_fee')} ${r.fuel}%`);
      const pl = (p) => (p ? `#${p}` : '?');
      return [tOr(`jr.kind.${r.kind}`, r.kind), r.parts?.length ? '' : (r.main || []).map(pl).join(', '), !(r.main || []).length && (r.from || r.to) ? `${pl(r.from)} → ${pl(r.to)}` : r.from ? `${t('an.obs.from')} ${pl(r.from)}` : '',
        r.parts?.length ? r.parts.map((p) => `${p.plate ? pl(p.plate) : p.model || '?'} ${dates(p.from, p.to)}`).join(' → ') : dates(r.dFrom, r.dTo), ...more, r.status === 'review' ? t('an.obs.review') : ''].filter(Boolean).join(' · ');
    }
    // Ответы на вопрос о записи: «как прочитал ИИ» и «верно у Наблюдателя» (или «клиент пересел», если номер другой машины)
    const spanW = (s) => `${dShortW(s?.from)}–${dShortW(s?.to)}`;
    const obsPick = (x, a) => (x.dateTypo?.impossible ? t('an.q.obsSpan', { x: spanW(x.dateTypo.options?.[a === 'fix' ? 0 : Number(String(a).replace('alt', ''))]) })
      : a === 'keep' && x.typo?.swap ? t('an.obs.swapYes', { from: `#${x.typo.now}`, to: `#${x.typo.was}` })
      : a === 'keep' ? t('an.q.obsKeep', { rec: recText(x.record, x.diff) }) : t('an.q.obsFix', { rec: recText(x.fix, x.diff) }));
    /** Номер в отчёте: опечатка, номер от другой модели или номера нет — какая это машина и что совпало */
    const typoText = (y) => t(y.swap ? 'an.obs.swap' : y.other ? 'an.obs.other' : y.pick ? 'an.obs.pick' : y.said ? 'an.obs.said' : y.single ? 'an.obs.single' : y.model ? 'an.obs.model' : 'an.obs.typo',
      { was: `#${y.was}`, now: `#${y.now}`, list: whyWords(y.why) });
    /** Сообщение группы, запись Наблюдателя и как прочитал ИИ */
    function obsBlock(x) {
      const li = [
        `💬 ${[x.author, when(x.ts)].filter(Boolean).join(' · ')}: «${x.text || ''}»`,
        `👁 ${t('an.obs.was', { rec: recText(x.record, x.diff) })}`,
        `🔎 ${t('an.obs.ai', { rec: recText(x.fix, x.diff) })}${x.aiWhy ? ` — ${x.aiWhy}` : ''}`,
        ...(x.typo ? [`🔁 ${typoText(x.typo)}`] : []),
        ...(x.dateTypo ? [`📅 ${dateTypoText(x.dateTypo)}`] : [])
      ];
      return `<ul class="an-flist">${li.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`;
    }
    /** Ошибка в месяце: «05.11–17.11 → 05.12–17.12» и что сошлось (дни, сумма, продолжение, Автопрокат) */
    function dateTypoText(dt) {
      const c = dt.checks || {};
      const mark = (v) => (v === true ? '✅' : v === false ? '❌' : '—');
      const list = [
        c.days !== null && c.days !== undefined ? `${mark(c.days)} ${t('an.dt.days', { n: dt.n ?? '—' })}` : '',
        c.sum !== null && c.sum !== undefined ? `${mark(c.sum)} ${t('an.dt.sum', { sum: thb(dt.sum) })}` : '',
        c.cont !== null && c.cont !== undefined ? `${mark(c.cont)} ${t('an.dt.cont', { d: dShortW(dt.prevEnd) })}` : '',
        c.ws !== null && c.ws !== undefined ? `${mark(c.ws)} ${dt.wsFrom ? t('an.dt.ws', { x: `${dShortW(dt.wsFrom)}–${dShortW(dt.wsTo)}` }) : t('an.dt.wsNo')}` : ''
      ].filter(Boolean).join(' · ');
      const proof = dt.proof ? ` · ✅ ${t(`an.dt.by.${dt.proof.src}`, { n: dt.proof.requestId ? `#${dt.proof.requestId}` : '' })}` : '';
      // Возврат раньше выдачи: сроков, которые могли иметь в виду, бывает несколько
      const head = dt.impossible ? t('an.dt.bad', { was: spanW(dt.was), now: (dt.proof ? [dt.now] : dt.options || [dt.now]).map(spanW).join(' / ') })
        : t('an.dt.head', { was: spanW(dt.was), now: spanW(dt.now) });
      return `${head}${proof}${list && !(dt.impossible && !dt.proof && dt.options?.length > 1) ? ` — ${list}` : ''}`;
    }
    const dShortW = (d) => (d ? `${String(d).slice(8, 10)}.${String(d).slice(5, 7)}` : '…');
    /** Сообщение группы и как его понял ИИ */
    /** «973 USD (33 085 ฿)»: сначала валюта, в которой платили */
    const paid = (cur, n) => (cur ? `${num(cur.amount)} ${cur.currency} (${thb(n)})` : thb(n));
    /** Одни и те же деньги: сумма портала, машина, часть отчёта */
    function twinVars(d) {
      const g = d.group || {};
      const list = d.portals || [];
      const sum = list.reduce((s, p) => s + (Number(p.thb) || 0), 0);
      return { sum: list.length === 1 ? paid(list[0].cur, sum) : thb(sum), car: [g.model, g.plate ? `#${g.plate}` : ''].filter(Boolean).join(' ') || '—', part: tOr(`an.tw.${d.part}`, d.part || ''), partSum: paid(d.partCur, d.partThb), day: day(g.day) };
    }
    /** Записи бухгалтера в портале и отчёт группы рядом: что с чем сравниваем */
    function twinBlock(x) {
      const g = x.group || {};
      const li = (x.portals || []).map((p) => `💵 ${t('an.tw.portal')}: ${paid(p.cur, p.thb)} · ${t(p.method === 'cash' ? 'an.tw.cash' : 'an.tw.transfer')} · ${[p.by, when(p.at)].filter(Boolean).join(' · ')}`);
      li.push(`💬 ${t('an.tw.group')}: ${[g.author, when(g.at)].filter(Boolean).join(' · ')} — ${t('an.tw.inReport', { part: tOr(`an.tw.${x.part}`, x.part || ''), sum: paid(x.partCur, x.partThb) })}`);
      if (x.diff) li.push(`± ${t('an.tw.diff', { sum: thb(Math.abs(x.diff)) })}`);
      if (x.why?.length) li.push(`🔎 ${whyText(x.why)}`);
      return `<ul class="an-flist">${li.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>${g.text ? `<p class="muted jr-small an-twtext">«${esc(g.text)}»</p>` : ''}`;
    }
    function msgBlock(x) {
      const li = [`💬 ${[x.author, when(x.ts)].filter(Boolean).join(' · ')}: «${x.text || ''}»`,
        `🔎 ${actText(x.amount && !x.mode ? 'cash' : 'act', x)}${x.aiWhy ? ` — ${x.aiWhy}` : ''}`];
      return `<ul class="an-flist">${li.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`;
    }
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
      if (o.status === 'two') return `${ic} ${t('an.st.two', { x: dates(bkDay(o.from), bkDay(o.to)) })}`;
      if (o.status === 'b_done') return `${ic} ${t('an.st.bDone', { x: dates(bkDay(o.from), bkDay(o.to)), rent: o.rent ? dates(bkDay(o.rent.from), bkDay(o.rent.to)) : '' })}`;
      if (o.status === 'b_keep') return `${ic} ${t('an.st.bKeep', { x: dates(bkDay(o.from), bkDay(o.to)), dup: o.dup ? dates(bkDay(o.dup.from), bkDay(o.dup.to)) : '' })}`;
      if (o.status === 'b_other') return `${ic} ${t('an.st.bOther')}`;
      if (o.status === 'b_none') return `${ic} ${t('an.st.bNone')}`;
      if (o.status === 'r_other') return `✏️ ${t('an.st.rOther')}`;
      if (o.status === 'r_none') return `${ic} ${t('an.st.rNone')}`;
      if (o.status === 'b_noshow') return `${ic} ${t('an.st.bNoShow', { x: dates(bkDay(o.from), bkDay(o.to)) })}`;
      if (o.status === 'b_moved') return `${ic} ${t('an.st.bMoved', { x: dates(bkDay(o.from), bkDay(o.to)), to: o.elsewhere?.plate ? `#${o.elsewhere.plate}` : '—' })}`;
      if (o.status === 'b_both') return `${ic} ${t('an.st.bBoth', { to: o.elsewhere?.plate ? `#${o.elsewhere.plate}` : '—' })}`;
      // «Куда переносим?» (бронь впереди, на машине аренда другого клиента)
      if (o.status === 'b_to') return `${ic} ${t('an.st.bTo', { x: dates(bkDay(o.from), bkDay(o.to)), to: [o.model, `#${o.plate}`].filter(Boolean).join(' ') })}`;
      if (o.status === 'b_twin') return `${ic} ${t('an.st.bTwin', { x: dates(bkDay(o.from), bkDay(o.to)) })}`;
      if (o.status === 'b_swap') return `${ic} ${t('an.st.bSwap', { keep: dates(bkDay(o.keep?.from), bkDay(o.keep?.to)), x: dates(bkDay(o.from), bkDay(o.to)), to: [o.model, `#${o.plate}`].filter(Boolean).join(' ') })}`;
      if (o.status === 'b_combo') {
        const [s1, s2] = o.segs || [];
        return `${ic} ${t('an.st.bCombo', { a: `#${s1?.plate || '?'} ${dates(bkDay(s1?.from), bkDay(s1?.to))}`, b: `#${s2?.plate || '?'} ${dates(bkDay(s2?.from), bkDay(s2?.to))}` })}`;
      }
      if (o.status === 'b_pick') return `${ic} ${o.clash ? t('an.st.bPickFor', { x: dates(bkDay(o.from), bkDay(o.to)) }) : t('an.st.bPick')}`;
      if (o.status === 'b_back') return `${ic} ${t('an.st.bBack', { to: `#${o.plate}`, d: day(bkDay(o.from)) })}`;
      if (o.status === 'b_cancel') return `${ic} ${t('an.st.bCancel', { x: dates(bkDay(o.from), bkDay(o.to)) })}`;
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

    /**
     * Аренда ↔ бронь (решение 18.12): аренда — факт, бронь — под вопросом; оба отчёта с временем и клиентом
     * (у клиента — только 4 последние цифры телефона), сравнение клиентов, бронь на другой машине, договор на бронь
     */
    function overlapPair(x) {
      // Две брони разных клиентов (решение 29.12): обе — брони, вопрос — кому дать другую машину
      const clash = x.case === 'clash';
      if (x.mode !== 'book_overlap' || !(clash || (x.type === 'rent' && x.v === 2)) || !x.a || !x.b) return '';
      const who = (c) => {
        const dg = String(c?.phone || '').replace(/\D/g, '');
        return dg.length >= 4 ? `…${dg.slice(-4)}` : (c?.name || '—');
      };
      const line = (ic, key, it) => `<li>${ic} <b>${esc(t(key))}:</b> ${esc(dates(bkDay(it.from), bkDay(it.to)))} · ${esc(t(it.src === 'group' ? 'an.ov.group' : 'an.ov.portal'))}${it.at ? ` ${esc(when(it.at))}` : ''} · ${esc(t('an.ov.client', { x: who(it.client) }))}</li>`;
      const cmp = x.case === 'same' ? 'an.ov.same' : x.case === 'unknown' ? 'an.ov.unknown' : 'an.ov.diff';
      const moved = x.elsewhere ? `<li>➡️ ${esc(t('an.ov.elsewhere', { car: `#${x.elsewhere.plate}`, x: dates(bkDay(x.elsewhere.from), bkDay(x.elsewhere.to)) }))}</li>` : '';
      const doc = x.bookDoc ? `<li>📄 ${esc(t('an.ov.doc', { n: x.bookDoc.number || `#${x.bookDoc.id}` }))}</li>` : '';
      return `<ul class="an-ovp">${clash ? line('📅', 'an.ov.bookOld', x.a) + line('🆕', 'an.ov.bookNew', x.b) : line('🔑', 'an.ov.rent', x.a) + line('📅', 'an.ov.book', x.b)}<li>👥 ${esc(t(cmp))}</li>${moved}${doc}</ul>`;
    }

    /** Почему закрыл невыданную бронь: клиент взял другую, выдали другому, отметили свободной, вышел срок */
    const staleWhy = (d) => t(`an.stale.${d.why || 'time'}`, { car: d.other?.plate ? `#${d.other.plate}` : '—', n: d.days ?? '—' });

    /** Что Аналитик сделал или предлагает — одной строкой */
    function actionText(kind, d) {
      if (kind === 'link') return t('an.do.link', { what: cLine(d.c || {}), req: d.requestId ? reqLine(d.request || { id: d.requestId }) : '' });
      if (kind === 'status' && d.mode === 'service_done') return t(d.why === 'rent' ? 'an.do.serviceDoneRent' : 'an.do.serviceDone', { car: car(d), at: atText(d.msgAt), rent: atText(d.rent?.from) });
      if (kind === 'status' && d.mode === 'booking_dates') {
        if (d.cancelled) return t('an.do.bookCancel', { car: car(d), x: dates(bkDay(d.portalFrom), bkDay(d.portalTo)) });
        return d.moved ? t('an.do.bookMove', { car: car(d), was: dates(bkDay(d.portalFrom), bkDay(d.portalTo)), x: dates(bkDay(d.moved.from), bkDay(d.moved.to)) })
          : t('an.do.bookPortal', { car: car(d), x: dates(bkDay(d.portalFrom), bkDay(d.portalTo)), ws: dates(bkDay(d.wsFrom), bkDay(d.wsTo || d.wsSeen)) });
      }
      // Одна бронь двумя записями (тот же ник клиента) — объединил
      if (kind === 'status' && d.mode === 'book_overlap' && d.case === 'twin') return t('an.do.ovTwin', { car: car(d), x: dates(bkDay(d.a?.from), bkDay(d.a?.to)) });
      // Две брони поменялись машинами: старая — на другую машину, как в Автопрокате
      if (kind === 'status' && d.mode === 'book_overlap' && d.case === 'swap') {
        return t('an.do.ovSwap', { car: car(d), keep: dates(bkDay(d.a?.from), bkDay(d.a?.to)), x: dates(bkDay(d.b?.from), bkDay(d.b?.to)), to: `#${d.moveTo?.to || d.swap?.plate || '—'}` });
      }
      // Аренда ↔ бронь: что сделал с бронью (аренду не трогает)
      if (kind === 'status' && d.mode === 'book_overlap' && (d.type === 'rent' || d.case === 'clash')) {
        const k = d.auto || d.best;
        if (['ahead', 'clash'].includes(d.case) && d.moveTo) return t('an.do.ovTo', { car: car(d), x: dates(bkDay(d.b?.from), bkDay(d.b?.to)), to: `#${d.moveTo.to}`, by: d.by || '' });
        if (['ahead', 'clash'].includes(d.case) && d.cancelId) return t('an.do.ovDropped', { car: car(d), x: dates(bkDay(d.b?.from), bkDay(d.b?.to)), by: d.by || '' });
        const key = k === 'done' ? 'an.do.ovDone' : k === 'moved' ? 'an.do.ovMoved' : k === 'noshow' ? 'an.do.ovNoShow' : 'an.do.ovOther';
        return t(key, { car: car(d), x: dates(bkDay(d.b?.from), bkDay(d.b?.to)), rent: dates(bkDay(d.a?.from), bkDay(d.a?.to)), to: d.elsewhere?.plate ? `#${d.elsewhere.plate}` : '—' });
      }
      // Аренда закончилась, возврат не отметили: залог вернули или просрочка больше двух недель
      if (kind === 'status' && (d.mode === 'money_return' || d.mode === 'rent_stale')) {
        return t(d.mode === 'rent_stale' ? 'an.do.rentStale' : 'an.do.moneyReturn', { car: car(d), x: dates(bkDay(d.rentFrom), bkDay(d.until)), at: dShort(bkDay(d.returnAt || d.until)) });
      }
      if (kind === 'status') {
        return t(d.src === 'group' ? 'an.do.statusGroup' : 'an.do.statusPortal', { car: car(d), portal: statusName(d.portalStatus), ws: statusName(d.wsStatus) });
      }
      if (kind === 'field') {
        const old = oldText(d);
        return t('an.do.field', { car: car(d), field: fieldName(d.field), value: fieldValue(d.field, d.value), from: fromName(d.from) }) + (old ? ` · ${old}` : '');
      }
      if (kind === 'merge' && d.undo) return t('an.do.merged', { list: (d.requests || []).map((r) => `#${r.id}`).join(', '), main: `#${d.mainId}`, what: cLine(d.c || {}) });
      if (kind === 'merge') return t('an.do.merge', { list: (d.requests || []).map((r) => `#${r.id}`).join(', '), main: `#${d.mainId}` });
      if (kind === 'pay') return t('an.do.pay', { money: payLine(d.pay || {}), rental: rentLine(d.rental || {}) });
      if (kind === 'expense') {
        return d.from ? t('an.do.expenseFlip', { exp: expLine(d.expense || {}), car: car(d), from: car(d.from) })
          : t('an.do.expense', { exp: expLine(d.expense || {}), car: car(d) });
      }
      if (kind === 'obs' && d.repeatOf) return t('an.do.repeat');
      if (kind === 'obs') return t('an.do.obs', { was: recText(d.record, d.diff), now: recText(d.fix, d.diff) });
      if (kind === 'act' || kind === 'cash') return actText(kind, d);
      if (kind === 'twin') return t('an.do.twin', twinVars(d));
      if (kind === 'replaced') return t(d.dup ? 'an.do.dupentry' : 'an.do.replaced', { other: d.dup ? tOr(`fin.pc.${d.next?.what}`, catName(d.next?.what)) : '', car: car(d) || '—', cat: tOr(`fin.pc.${d.what}`, catName(d.what)), sum: thb(d.thb), next: thb(d.next?.thb), day: day(d.day) });
      if (kind === 'invpay') return t('an.do.invpay', { sum: thb(d.pay?.thb), day: day(d.pay?.day), name: d.name || '—' });
      // Бронь перенесена из Автопроката по скриншоту
      if (kind === 'wsimport') {
        const asks = (d.ask || []).map((k) => t(`wsi.ask.${k}`)).join(', ');
        if (d.kind === 'rent') return t('an.do.wsimportRent', { car: car(d), x: dates(String(d.from || '').slice(0, 10), String(d.to || '').slice(0, 10)), client: d.client || '—' });
        return t('an.do.wsimport', { car: car(d), x: dates(String(d.from || '').slice(0, 10), String(d.to || '').slice(0, 10)), client: d.client || '—', sum: thb(d.total) })
          + (asks ? ` · ❓ ${asks}` : '');
      }
      // Бронь отменена или перенесена по ответу сотрудника на вопрос «выдали?»
      // Бронь выдали без отчёта (аренда в Автопрокате, задание забрать) — внёс аренду
      if (kind === 'bookans' && d.mode === 'issued') {
        return t('an.do.bookIssued', { car: car(d), x: dates(bkDay(d.from), bkDay(d.until)), why: d.src === 'ws' ? t('an.issued.ws') : t('an.issued.group', { at: atText(d.at) }) });
      }
      // Аренду только из Автопроката внёс по ответу сотрудника «кто брал и сколько заплатил»
      if (kind === 'bookans' && d.mode === 'ws_rent') {
        return t(d.past ? 'an.do.wsRentPast' : 'an.do.wsRentNow', { car: car(d), x: dates(bkDay(d.from), bkDay(d.to)), client: d.client || '—',
          sum: d.free ? t('an.wsRent.free') : d.sum ? thb(d.sum) : '—', who: d.by || '—' });
      }
      if (kind === 'bookans' && d.mode === 'stale') {
        return t('an.do.bookStale', { car: car(d), x: dates(bkDay(d.from), bkDay(d.to)), why: staleWhy(d) }) + (d.prepaid ? ` · ${t('an.do.bookStalePaid', { sum: thb(d.prepaid) })}` : '');
      }
      if (kind === 'bookans') {
        const who = { who: d.by || '—', where: t(d.where === 'portal' ? 'an.ov.portal' : 'an.ov.group') };
        if (d.mode === 'move') return t('an.do.bookAnsMove', { car: car(d), was: dates(bkDay(d.wasFrom), bkDay(d.wasTo)), x: dates(bkDay(d.from), bkDay(d.to)), ...who });
        // «Booking cancelled» в группе: снял сам, без вопроса. У брони без номера машины — модель из отчёта
        return t(d.where === 'message' ? 'an.do.bookMsgCancel' : 'an.do.bookAnsCancel', { car: d.plate ? car(d) : esc(d.what || '—'), x: d.from ? dates(bkDay(d.from), bkDay(d.to)) : '', why: tOr(`ops.cx.${d.code}`, d.code || ''), ...who })
          + (d.refund && d.refund !== 'kept' ? ` · ${t(`an.do.bookAnsRefund.${d.refund}`)}` : '');
      }
      return kind;
    }

    /** Сумма в своей валюте: «500 ฿», «200 USD» */
    const money = (n, cur) => (n === null || n === undefined ? '—' : !cur || cur === 'THB' ? `${num(n)} ฿` : `${num(n)} ${cur}`);
    const works = (list) => (list || []).map((w) => tOr(`cr.w.${w}`, w)).join(', ');
    /** Действие по сообщению группы или деньги — словами */
    function actText(kind, d) {
      if (d.mode === 'repair_cost') return t('an.act.repair_cost', { car: car(d) || '—', from: day(d.from), to: day(d.to) });
      if (kind === 'cash') {
        return t(d.dir === 'in' ? 'an.do.cashIn' : 'an.do.cashOut', { sum: money(d.amount, d.currency), cat: catName(d.category), car: car(d) || '—', day: day(d.day) }) + (d.own ? ` · ${t('an.do.ownMoney', { who: d.author || '—' })}` : '');
      }
      const vars = { car: car(d) || '—', until: day(d.until), from: day(d.from), to: day(d.to), when: d.when ? day(d.when) : '—',
        works: works(d.works) || '—', km: d.km ? `${num(d.km)} km` : '', next: d.nextKm ? `${num(d.nextKm)} km` : '',
        agent: d.agentName || '', sum: d.amount ? money(d.amount, d.currency) : '', what: t(d.what === 'rent' ? 'an.act.rent' : 'an.act.booking') };
      if (d.mode === 'service_book') return t('an.do.svcBook', vars) + (vars.km ? ` · ${vars.km}` : '') + (vars.next ? ` · ${t('an.do.next', vars)}` : '');
      if (d.mode === 'breakdown') return t('an.do.breakdown', vars) + (d.taskId ? ` · ${t(d.jobId ? 'an.do.jobMade' : 'an.do.taskMade', { n: d.taskId })}` : '');
      if (d.mode === 'delivery') return t('an.do.delivery', vars) + (vars.sum ? ` · ${t('an.do.collect', vars)}` : '');
      return tOr(`an.do.act.${d.swapBack ? 'repair_back' : d.mode}`, d.mode, vars);
    }

    /* ------------------------------------------------ Основание для решения */

    /** Что показать рядом с вопросом или строкой плана: машина, сообщение группы, документы */
    function evParams(kind, d) {
      if (kind === 'status') {
        const days = Array.isArray(d.days) && d.days[0] ? [bkDay(d.days[0]), bkDay(d.days[1] || d.days[0])]
          : (d.mode === 'ws_booking' || d.mode === 'ws_rent') && d.from ? [bkDay(d.from), bkDay(d.to || d.seen || d.from)] : null;
        // Аренда ↔ бронь: оба сообщения с подписями «аренда — факт» и «бронь под вопросом», договор на бронь
        if (d.mode === 'book_overlap' && d.v === 2) {
          const pair = [[d.rentMsg, 'rent'], [d.bookMsg, 'book']].filter((x) => x[0]);
          return { plate: d.plate || '', msg: pair.map((x) => String(x[0])).join(','), tags: pair.map((x) => x[1]).join(','),
            docs: d.bookDoc?.id ? String(d.bookDoc.id) : '', cal: true, days };
        }
        return { plate: d.plate || '', msg: d.msgId ? String(d.msgId) : '', docs: '', cal: true, days };
      }
      if (kind === 'fleet') return { plate: d.plate || '', msg: d.mode === 'plate' && d.messageId ? String(d.messageId) : '', docs: '', cal: Boolean(d.plate) };
      if (kind === 'obs') return { plate: d.plate || '', msg: d.messageId ? String(d.messageId) : '', docs: '', cal: false };
      // Действие по сообщению: само сообщение и машина (календарь — у ремонта и брони)
      if (kind === 'act') {
        const ref = String(d.ref || '');
        const msg = d.messageId ? String(d.messageId) : ref.startsWith('group:') ? ref.slice(6) : '';
        const days = d.from ? [String(d.from).slice(0, 10), String(d.to || d.from).slice(0, 10)] : null;
        return { plate: d.plate || '', msg, docs: '', cal: Boolean(d.plate) && ['repair_until', 'repair_overlap', 'agent', 'repair_done'].includes(d.mode), days };
      }
      if (kind === 'wsimport' || kind === 'bookans') {
        return { plate: d.plate || '', msg: d.mode === 'issued' && d.ref ? String(d.ref) : '', docs: '', cal: Boolean(d.plate), days: d.from ? [String(d.from).slice(0, 10), String(d.until || d.to || d.from).slice(0, 10)] : null };
      }
      if (kind === 'cash' && d.mode === 'repair_cost') {
        return { plate: d.plate || '', msg: '', docs: '', cal: Boolean(d.plate), days: d.from ? [d.from, d.to] : null, acc: d.from ? { from: d.from, to: addDay(d.to, 3), kind: 'expense' } : null };
      }
      if (kind === 'cash') {
        return { plate: d.plate || '', msg: d.messageId ? String(d.messageId) : '', docs: '', cal: false,
          acc: d.day ? { from: addDay(d.day, -1), to: addDay(d.day, 1), kind: d.dir === 'in' ? 'income' : 'expense' } : null };
      }
      if (kind === 'link' || (kind === 'merge' && d.c)) {
        const c = d.c || {};
        const ref = String(c.ref || '');
        return { plate: c.plate || '', msg: ref.startsWith('group:') ? ref.slice(6) : '', docs: '', cal: Boolean(c.plate),
          days: c.from ? [String(c.from).slice(0, 10), String(c.to || c.from).slice(0, 10)] : null };
      }
      if (kind === 'field') {
        const froms = d.values ? d.values.map((v) => v.from) : [d.from];
        const docs = froms.map((f) => /^(?:contract|return):(\d+)$/.exec(String(f || ''))).filter(Boolean).map((m) => m[1]);
        // Налог и страховка: сообщение рабочей группы (текст или фото документа)
        // Фото рабочей группы (панель, техпаспорт) — то же сообщение с фото
        const msg = froms.map((f) => /^(?:group|photo|book|dash):(.+)$/.exec(String(f || ''))).find(Boolean)?.[1] || '';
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
      // Одни и те же деньги: отчёт группы и строки бухгалтера ±1 день
      if (kind === 'twin') {
        const g = d.group || {};
        return { plate: g.plate || '', msg: g.id ? String(g.id) : '', docs: '', cal: false,
          acc: g.day ? { from: addDay(g.day, -1), to: addDay(g.day, 1), kind: 'income' } : null };
      }
      // Заменённая запись: строки бухгалтера этого дня
      if (kind === 'replaced') return { plate: d.plate || '', msg: '', docs: '', cal: false, acc: d.day ? { from: d.day, to: d.day, kind: d.expense ? 'expense' : 'income' } : null };
      // Выплата инвестору: записи бухгалтера ±1 день
      if (kind === 'invpay') {
        const p = d.pay || {};
        const id = String(p.src || '');
        return { plate: p.plate || '', msg: /^(?:note|msg):/.test(id) ? id.replace(/^\w+:/, '') : '', docs: '', cal: false,
          acc: p.day ? { from: addDay(p.day, -1), to: addDay(p.day, 1), kind: 'expense' } : null };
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
      if (p.tags) qs.set('tags', p.tags);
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
      // С какого дня показывать полосу: дни вопроса (за 2 дня до них), иначе сегодня — прокрутка после вставки (scrollCals)
      const pin = a >= c.from && a <= c.to ? a : c.today >= c.from && c.today <= c.to ? c.today : c.from;
      const start = Math.max(1, col(pin) - 2);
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
        <div class="an-cal__scroll" data-an-cal-key="${esc(`${base}|${c.from}`)}" data-an-cal-start="${start}"><div class="an-cal__grid" style="--days:${c.days}">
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
        // Аренда — факт, бронь — под вопросом (вопрос о пересечении); иначе 📌 — на это сообщение опирается портал
        const tag = m.tag === 'rent' ? `🔑 ${t('an.ov.rent')} · ` : m.tag === 'book' ? `📅 ${t('an.ov.book')} · ` : m.pinned ? '📌 ' : '';
        return `<li class="an-msg${m.pinned ? ' is-pinned' : ''}${m.tag ? ` is-${esc(m.tag)}` : ''}">
          <button type="button" class="an-msg__top" data-an-msg="${esc(m.id)}" aria-expanded="${open}">
            <span>${esc(tag)}${esc(when(m.ts))} · ${esc(m.author || '—')}${counted ? ` · ${esc(counted)}` : ''}</span>
            <span class="an-msg__short">«${esc(short)}»</span>
            <span class="muted" aria-hidden="true">${open ? '▴' : '▸'}</span>
          </button>${body}
        </li>`;
      }).join('');
      return `<div class="an-ev__msgs"><p class="an-ev__h">💬 ${esc(t('an.ev.msgs'))}</p><ul class="an-msgs">${rows}</ul>
        ${list.some((m) => m.pinned && !m.tag) ? `<p class="muted jr-small">📌 ${esc(t('an.ev.pinned'))}</p>` : ''}</div>`;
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
      const from = st.evFrom.has(base) ? st.evFrom.get(base) : calFromFor(p.days);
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

    /* ------------------------------------------- Доска (решение 13.12): короткие карточки по колонкам */

    // Колонки: ждут вас → выясняет (план, вопросы в группе) → сделал сам → решено вами; «📜 Журнал» — всё подряд по времени
    const COLS = ['wait', 'work', 'self', 'done'];
    const COL_ICON = { wait: '❓', work: '🕒', self: '✅', done: '✔️', log: '📜' };
    const COL_CAP = 8;
    const LOG_CAP = 12;
    const WORK_Q = new Set(['queued', 'asked', 'unclear']);

    function render() {
      requestAnimationFrame(() => scrollCals(document));
      return `<div class="an">${renderHead()}${renderBody()}</div>`;
    }

    /** Окно календаря по умолчанию: дни вопроса дальше двух недель от сегодня — окно с недели до них */
    function calFromFor(days) {
      if (!days || !days[0]) return '';
      const today = new Date().toISOString().slice(0, 10);
      const lo = addDay(today, -14);
      const hi = addDay(today, 13);
      if (days[0] >= lo && (days[1] || days[0]) <= hi) return '';
      return addDay(days[0], -7);
    }
    /** Мини-календарь шире экрана: сразу показать дни вопроса; после перерисовки — там, куда листали рукой */
    function scrollCals(root) {
      for (const el of root.querySelectorAll('.an-cal__scroll[data-an-cal-start]')) {
        if (el.dataset.anCalDone) continue;
        el.dataset.anCalDone = '1';
        if (el.scrollWidth <= el.clientWidth + 1) continue;
        const kept = st.calLeft.get(el.dataset.anCalKey);
        if (kept !== undefined) { el.scrollLeft = kept; continue; }
        const cell = el.querySelector(`.an-cal__head > :nth-child(${Number(el.dataset.anCalStart) || 1})`);
        const label = el.querySelector('.an-cal__label');
        if (!cell) continue;
        const left = cell.getBoundingClientRect().left - el.getBoundingClientRect().left + el.scrollLeft - (label ? label.offsetWidth + 6 : 0);
        el.scrollLeft = Math.max(0, left);
      }
    }
    // Куда листали календарь рукой — запомнить (перерисовка не сбивает)
    document.addEventListener('scroll', (e) => {
      const el = e.target;
      if (el instanceof Element && el.classList.contains('an-cal__scroll') && el.dataset.anCalDone) st.calLeft.set(el.dataset.anCalKey, el.scrollLeft);
    }, true);

    function renderHead() {
      const d = st.data;
      const dis = st.busy ? ' disabled' : '';
      const btns = d ? `<div class="an-head__btns">
          <button type="button" class="btn btn--small" data-an-run${dis || (d.on ? '' : ' disabled')}>🔄 ${esc(t('an.run'))}</button>
          <button type="button" class="btn btn--small" data-an-team>🪪 ${esc(t('an.card'))}</button>
        </div>` : '';
      return `<section class="card an-head">
        <div class="an-head__top"><h2>🔎 ${esc(t('tab.analyst'))}</h2>${btns}</div>
        <p class="muted jr-small">${esc(t('an.lead'))}</p>
      </section>`;
    }

    /** Что в какой колонке; фильтр «Статусы и данные / Финансы» — для всех колонок */
    function columns() {
      const d = st.data;
      const ok = (kind) => st.fam === 'all' || (st.fam === 'money') === MONEY_HYP.has(kind);
      const qs = (d.questions?.list || []).filter((x) => WORK_Q.has(x.state));
      return {
        // Вопросы по отчётам группы Аналитик задаёт их авторам — они в «Выясняет», а не здесь
        wait: d.hypotheses.filter((h) => ok(h.kind) && !h.toGroup).map((x) => ({ type: 'hyp', x })),
        work: [...d.plan.filter((a) => ok(a.kind)).map((x) => ({ type: 'act', x })), ...(st.fam === 'money' ? [] : qs.map((x) => ({ type: 'q', x })))],
        self: d.journal.filter((a) => ok(a.kind)).map((x) => ({ type: 'act', x })),
        done: d.decided.filter((h) => ok(h.kind)).map((x) => ({ type: 'dec', x }))
      };
    }
    /** Колонка на телефоне: выбранная плиткой, иначе первая непустая из «ждут вас → выясняет → сделал сам» */
    const shownCol = (c) => st.col || ['wait', 'work', 'self'].find((k) => c[k].length) || 'wait';

    function renderBody() {
      if (st.failed) return `<p class="empty">${esc(t('app.loadFailed'))}</p>`;
      if (!st.data) return `<p class="empty">${esc(t('app.loading'))}</p>`;
      const d = st.data;
      const msg = st.msg && !st.msg.hyp ? `<p class="md-status${st.msg.error ? ' is-error' : ''}" role="status">${esc(st.msg.text)}</p>` : '';
      const off = d.on ? '' : `<section class="card an-off"><h3>⏸️ ${esc(t('an.off'))}</h3><p>${esc(t('an.offText'))}</p>
        <button type="button" class="btn btn--small" data-an-team>🪪 ${esc(t('an.offOpen'))}</button></section>`;
      const c = columns();
      const log = logEvents();
      const col = shownCol(c);
      // Компьютер: доска из 4 колонок и журнал; телефон: одна колонка (или журнал) — по плитке
      // 🎯 Цель — 0 (решение 14.12): ⚠, пустые поля, неуверенность в ฿ и «не нашли оплату»
      return `${off}${ctx.unc ? ctx.unc.render('analyst') : ''}${ctx.learn ? ctx.learn.link() : ''}${renderTiles(c, log, col)}${ctx.wsi ? ctx.wsi.block() : ''}${msg}${renderDry()}${renderFam()}
        <div class="an-main" data-col="${col}">${renderBoard(c, col)}${renderLog(log)}</div>
        ${renderExtra()}`;
    }

    /** Плитки-счётчики: нажатие ведёт к своим карточкам */
    function renderTiles(c, log, col) {
      const s = st.data.summary || {};
      const n = { wait: c.wait.length, work: c.work.length, self: c.self.length, done: c.done.length, log: log.length };
      return `<div class="mcrm-tiles an-tiles" role="group" aria-label="${esc(t('tab.analyst'))}">${[...COLS, 'log'].map((k) => {
        const cls = `${k === 'wait' && n[k] ? ' is-hot' : ''}${k === col ? ' is-on' : ''}${n[k] ? '' : ' is-zero'}`;
        const sub = k === 'self' && s.applied24h ? `<em class="an-tile__sub">${esc(t('an.b.today', { n: s.applied24h }))}</em>` : '';
        return `<button type="button" class="mcrm-t${cls}" data-an-col="${k}" aria-pressed="${k === col}"><b>${n[k]}</b><small>${COL_ICON[k]} ${esc(t(`an.b.${k}`))}</small>${sub}</button>`;
      }).join('')}</div>${s.score ? `<p class="an-score">📊 ${esc(t('ov.anScore', s.score))}${s.score.noAnswer ? ` · <b>${esc(t('ov.anNoAnswer', { n: s.score.noAnswer }))}</b>` : ''}</p>` : ''}`;
    }

    /** «Все / Статусы и данные / Финансы»: цифра — сколько ждут вашего ответа */
    function renderFam() {
      const hs = st.data.hypotheses.filter((h) => !h.toGroup);
      const money = hs.filter((h) => MONEY_HYP.has(h.kind)).length;
      const chips = [['all', t('an.b.all'), hs.length], ['data', `🚗 ${t('an.ht.data')}`, hs.length - money], ['money', `💰 ${t('an.ht.money')}`, money]];
      return `<div class="chips an-fam" role="group" aria-label="${esc(t('an.b.fam'))}">
        ${chips.map(([k, l, n]) => `<button type="button" class="chip" data-an-fam="${k}" aria-pressed="${st.fam === k}">${esc(l)} <b>${n}</b></button>`).join('')}
        <span class="muted jr-small">${esc(t('an.b.famHint'))}</span>
      </div>`;
    }

    function renderBoard(c, col) {
      return `<div class="anb">${COLS.map((k) => {
        const list = c[k];
        const all = st.colAll.has(k);
        const shown = all ? list : list.slice(0, COL_CAP);
        const more = list.length > COL_CAP ? `<button type="button" class="an-link anb__more" data-an-colall="${k}">${esc(all ? t('an.b.less') : t('an.showAll', { n: list.length }))}</button>` : '';
        const lead = t(`an.b.${k}Lead`) + (k === 'work' && st.data.questions && !st.data.questions.on ? ` ${t('an.qsOff')}` : '');
        return `<section class="anb__col${k === col ? ' is-shown' : ''}${st.col === k ? ' is-on' : ''}" data-an-colbox="${k}">
          <h3 class="anb__head"><span>${COL_ICON[k]} ${esc(t(`an.b.${k}`))}</span><b>${list.length}</b></h3>
          <p class="anb__lead muted">${esc(lead)}</p>
          ${shown.length ? shown.map(shortCard).join('') : `<p class="anb__empty muted">${esc(t(`an.b.${k}None`))}</p>`}
          ${more}
        </section>`;
      }).join('')}</div>`;
    }

    /** Убрать машину в начале текста — она уже в первой строке карточки */
    const stripCar = (text, head) => (head && String(text).startsWith(head) ? String(text).slice(head.length).replace(/^[\s:—–-]+/, '') : String(text));
    /** Машина (или сумма) — первая строка короткой карточки */
    function carOf(kind, d) {
      if (d.plate) return car(d);
      if (kind === 'twin' && d.group?.plate) return `#${d.group.plate}`;
      if (d.c?.plate || d.c?.model) return car(d.c);
      if (d.rental?.plate) return car(d.rental);
      if (d.pay) return thb(d.pay.thb);
      if (d.expense) return thb(d.expense.thb);
      if (kind === 'cash') return d.mode === 'repair_cost' ? car(d) : money(d.amount, d.currency);
      if (kind === 'merge') return d.name || '';
      if (kind === 'fleet') return d.model || '';
      return '';
    }
    const verdictText = (a) => (a.state === 'planned' ? `🧪 ${t('an.c.planned')}`
      : a.state === 'undone' && a.data?.selfUndo ? `↩ ${t(`an.self.${a.data.selfUndo}`)}`
        : a.state === 'undone' ? `↩ ${t('an.undoneBy', { name: a.undoneBy || '—' })}`
          : a.verdict === 'ok' ? `✅ ${t('an.v.ok')}` : a.verdict === 'wrong' ? `❌ ${t('an.v.wrong')}` : `⏳ ${t('an.v.wait')}`);

    /** Короткая карточка: машина и суть; нажатие — окно со всем разбором */
    function shortCard({ type, x }) {
      const d = x.data || {};
      let head = carOf(x.kind, d) || tOr(`an.hk.${x.kind}`, x.kind || '');
      let icon = iconOf(KIND_ICON, x.kind, d);
      let gist = '';
      let meta = '';
      let cls = '';
      if (type === 'hyp') {
        const best = x.kind === 'status' ? statusOpt(x, x.status?.best) : null;
        icon = iconOf(HYP_ICON, x.kind, d);
        gist = stripCar(hypModel(x).q, head) + (best ? ` · ${t('an.b.think', { x: statusWords(best) })}` : '');
        meta = `${x.confidence}%`;
        cls = ' is-wait';
      } else if (type === 'q') {
        head = x.plate ? `#${x.plate}` : t('an.b.groupQ');
        icon = Q_ICON[x.state] || '💬';
        // Вопрос бухгалтеру — по-тайски; на доске — о чём он, на языке портала
        gist = x.debt ? debtLine(x) : x.cost ? costLine(x) : x.text;
        meta = whenShort(x.at);
      } else if (type === 'dec') {
        icon = x.state === 'yes' ? '✔️' : x.state === 'gone' ? '💨' : '✖️';
        gist = x.state === 'gone' ? t('an.b.gone') : stripCar(answerText(x), head);
        meta = whenShort(x.decidedAt);
      } else {
        gist = stripCar(actionText(x.kind, d), head);
        meta = x.state === 'planned' ? `🧪 ${x.confidence}%` : `${x.state === 'undone' ? '↩ ' : ''}${whenShort(x.appliedAt || x.at)}`;
        if (x.state === 'undone') cls = ' is-undone';
      }
      return `<button type="button" class="anc${cls}" data-an-card="${type}:${x.id}">
        <span class="anc__top"><span aria-hidden="true">${icon}</span><b class="anc__car">${esc(head)}</b></span>
        <span class="anc__gist">${esc(gist)}</span>
        ${meta ? `<span class="anc__meta">${esc(meta)}</span>` : ''}
      </button>`;
    }

    /** Журнал: что сделал сам, что отменили, о чём спросил вас и группу, что вы ответили — по времени */
    function logEvents() {
      const d = st.data;
      const ev = [];
      const add = (at, icon, text, ref, cls = '') => { if (at) ev.push({ at: String(at), icon, text, ref, cls }); };
      for (const a of d.journal) {
        add(a.appliedAt || a.at, iconOf(KIND_ICON, a.kind, a.data) || '✅', `${t('an.l.self')}: ${actionText(a.kind, a.data || {})}`, `act:${a.id}`);
        if (a.state === 'undone') add(a.undoneAt, '↩', a.data?.selfUndo ? t(`an.self.${a.data.selfUndo}`) : t('an.l.undone', { name: a.undoneBy || '—' }), `act:${a.id}`, 'is-undo');
      }
      for (const a of d.plan) add(a.at, '🧪', `${t('an.l.plan')}: ${actionText(a.kind, a.data || {})}`, `act:${a.id}`);
      for (const h of d.hypotheses) add(h.at, '❓', `${t('an.l.ask')}: ${hypModel(h).q}`, `hyp:${h.id}`, 'is-wait');
      for (const h of d.decided) {
        add(h.decidedAt, h.state === 'yes' ? '✔️' : h.state === 'gone' ? '💨' : '✖️',
          h.state === 'gone' ? `${tOr(`an.hk.${h.kind}`, h.kind)}: ${t('an.b.gone')}` : `${h.decidedBy || '—'}: ${answerText(h)}`, `dec:${h.id}`);
      }
      for (const x of d.questions?.list || []) add(x.at, '💬', `${t('an.l.group')}: ${x.text}${x.answer ? ` → «${x.answer}»` : ''}`, `q:${x.id}`);
      return ev.sort((a, b) => b.at.localeCompare(a.at));
    }

    function renderLog(log) {
      const shown = st.jAll ? log : log.slice(0, LOG_CAP);
      const rows = shown.map((e) => `<li><button type="button" class="anl${e.cls ? ` ${e.cls}` : ''}" data-an-card="${esc(e.ref)}">
          <span class="anl__at">${esc(when(e.at))}</span><span class="anl__x"><span aria-hidden="true">${e.icon}</span> ${esc(e.text)}</span>
        </button></li>`).join('');
      const more = log.length > LOG_CAP ? `<button type="button" class="an-link" data-an-all>${esc(st.jAll ? t('an.b.less') : t('an.showAll', { n: log.length }))}</button>` : '';
      return `<section class="card an-log${st.col === 'log' ? ' is-on' : ''}" data-an-colbox="log">
        <h3>📜 ${esc(t('an.l.title'))}</h3>
        <p class="muted jr-small">${esc(t('an.l.lead'))}</p>
        ${rows ? `<ul class="an-log__list">${rows}</ul>${more}` : `<p class="muted">${esc(t('an.journalNone'))}</p>`}
      </section>`;
    }

    /** Настройки, точность правил, пустые поля, Автопрокат — свёрнуто внизу */
    function renderExtra() {
      return `<details class="card an-extra"${st.extraOpen ? ' open' : ''}>
        <summary data-an-extra>⚙ ${esc(t('an.b.extra'))}</summary>
        <div class="an-grid">${renderSettings()}${renderMissing()}${renderWs()}${renderRules()}</div>
      </details>`;
    }

    /** Пробный режим: «Применить» — пункты плана в колонке «Выясняет» */
    function renderDry() {
      const d = st.data;
      if (!d.dry && !d.plan.length) return '';
      const apply = d.plan.length ? `<button type="button" class="btn btn--primary btn--small" data-an-apply${st.busy ? ' disabled' : ''}>✅ ${esc(t('an.apply', { n: d.plan.length }))}</button>` : '';
      return `<section class="card an-dry"><p class="jr-small"><b>🧪 ${esc(t('an.dryTitle'))}.</b> ${esc(t(d.dry ? 'an.dryText' : 'an.planLeft'))}</p>${apply}</section>`;
    }

    /* ------------------------------------------------- Окно карточки: весь разбор */

    /** Вопрос в группе, по ответу на который Аналитик что-то внёс (from: «answer:ID») */
    function questionOf(from) {
      const m = /^answer:(\d+)$/.exec(String(from || ''));
      return m ? (st.data?.questions?.list || []).find((x) => x.id === Number(m[1])) || null : null;
    }
    const dl = (rows) => `<dl class="an-ev__sum">${rows.filter(Boolean).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;

    /** Что сделал (или собирается сделать) сам: что, когда, почему, по какому вопросу, основание; «Отменить» */
    function actCard(a, question = null) {
      const d = a.data || {};
      const why = autoWhy(a);
      const qx = question || questionOf(d.from);
      const qBlock = qx ? `<div class="an-rs"><p class="an-rs__h">💬 ${esc(t('an.c.question'))} · ${esc(when(qx.at))}</p><p>${esc(qx.text)}</p>
        ${qx.answer ? `<p>🗨 <b>${esc(t('an.c.answer'))}:</b> ${esc(qx.answer)}</p>` : ''}</div>` : '';
      const undo = a.state === 'applied' ? `<div class="an-btns"><button type="button" class="btn btn--small" data-an-undo="${esc(String(a.id))}"${st.busy ? ' disabled' : ''}>↩ ${esc(t('an.undo'))}</button></div>` : '';
      return `<div class="an-det">
        <p class="an-hyp__q">${iconOf(KIND_ICON, a.kind, d)} ${esc(carOf(a.kind, d) || tOr(`an.hk.${a.kind}`, a.kind))}</p>
        ${dl([
          [t('an.c.what'), actionText(a.kind, d)],
          [t('an.c.when'), when(a.appliedAt || a.at)],
          why ? [t('an.c.why'), why] : null,
          [t('an.c.rule'), `${ruleName(a.rule)} · ${a.confidence}%`],
          [t('an.c.check'), verdictText(a)]
        ])}
        ${qBlock}
        ${evParams(a.kind, d) ? evBlock(a.kind, d) : ''}
        ${undo}
      </div>`;
    }

    /** В портале не хватает денег: бухгалтеру написали, что внести, и ждём (moneyNeeds.js) */
    function needText(n) {
      const state = n.doneAt ? 'done' : n.stopAt ? 'stop' : n.sentAt ? 'sent' : 'wait';
      return `${thb(n.thb)} · ${t(`an.need.${state}`)}`;
    }

    /** Вопрос, на который уже ответили (или он снялся сам) */
    function decCard(h) {
      return `<div class="an-det">
        <p class="an-hyp__q">${iconOf(HYP_ICON, h.kind, h.data)} ${esc(hypModel(h).q)}</p>
        ${dl([
          [t('an.c.answer'), h.state === 'gone' ? t('an.b.gone') : answerText(h)],
          h.state === 'gone' ? null : [t('an.c.who'), `${h.decidedBy || '—'} · ${when(h.decidedAt)}`],
          h.reason ? [t('an.c.reason'), h.reason] : null,
          h.data?.task ? [t('an.c.task'), t('an.q.task', { n: h.data.task })] : null,
          h.data?.need ? [t('an.c.need'), needText(h.data.need)] : null,
          [t('an.c.asked'), `${when(h.at)} · ${ruleName(h.rule)} · ${h.confidence}%`]
        ])}
        ${evParams(h.kind, h.data) ? evBlock(h.kind, h.data) : ''}
      </div>`;
    }

    /** «Вопрос бухгалтеру: заплатил ли клиент долг …» */
    const debtLine = (x) => t('an.q.ctx.debt', { sum: `${x.debt.cur ? `${num(x.debt.cur.amount)} ${x.debt.cur.currency} ≈ ` : ''}${thb(x.debt.thb)}`, d: dShort(x.debt.day) });

    /** «Вопрос бухгалтеру: за какую технику налог и страховка …» */
    const costLine = (x) => t('an.q.ctx.cost', { sum: thb(x.cost.part), total: thb(x.cost.thb), n: x.cost.id, d: dShort(x.cost.day) })
      + (x.cost.cars.length ? ` → ${x.cost.cars.join(', ')}` : '');

    /** Вопрос в рабочей группе: о чём спросил, что известно, и ответ прямо здесь (если вы уже знаете) */
    function qCard(x) {
      const id = x.id;
      const open = WORK_Q.has(x.state);
      const dis = st.busy ? ' disabled' : '';
      const missing = (x.missing || []).map((k) => tOr(`an.q.miss.${k}`, k)).join(', ');
      const ctxLine = x.kind === 'overdue' ? t('an.q.ctx.overdue', { d: dShort(x.until) })
        : x.kind === 'notissued' ? t('an.q.ctx.notissued', { d: dShort(x.from) })
          : x.kind === 'swap' ? t('an.q.ctx.swap', { d: dShort(x.day) })
          : x.kind === 'wsext' ? t('an.q.ctx.wsext', { ws: dShort(x.wsUntil), p: dShort(x.portalUntil) })
            : x.kind === 'tax' ? t('an.q.ctx.tax', { d: x.until ? `${dShort(x.until)}.${String(x.until).slice(0, 4)}` : '…' })
              : x.kind === 'regbook' ? t('an.q.ctx.regbook', { x: missing || '—' })
              : x.kind === 'regbooks' ? t('an.q.ctx.regbooks', { n: x.books?.items.length || 0, total: x.books?.total || 0, read: x.books?.read || 0, none: x.books?.none || 0 })
              : x.kind === 'year' ? t('an.q.ctx.year', { n: x.year?.clients || 0, c: x.year?.cars || 0 })
              : x.kind === 'noplate' ? t('an.q.ctx.noplate', { d: `${dShort(x.from)}–${dShort(x.to || x.from)}` })
              : x.kind === 'repair_date' ? t('an.q.ctx.repairDate', { d: dShort(x.from) })
                : x.kind === 'repair_late' ? t('an.q.ctx.repairLate', { d: dShort(x.until) })
                  : x.kind === 'repair_ready' ? t('an.q.ctx.repairReady', { d: dShort(x.doneDay), n: `S-${x.jobId}` })
                  : x.kind === 'debt' && x.debt ? debtLine(x)
                  : x.kind === 'cost' && x.cost ? costLine(x)
                  : x.kind === 'msg' ? t('an.q.ctx.msg') : '';
      const rep = x.report ? `<div class="an-q__rep">
          <p class="an-ev__h">📝 ${esc(t('an.q.report'))}${x.report.by ? ` · ${esc(x.report.by)}` : ''} · ${esc(when(x.report.at))}</p>
          <p class="an-det__text">${esc(x.report.text)}</p>
          ${missing ? `<p class="jr-small"><b>${esc(t('an.q.missing'))}:</b> ${esc(missing)}</p>` : ''}
        </div>` : '';
      const thread = (x.answers || []).length ? `<ul class="an-q__thread">${x.answers.map((a) => `<li>
          <span class="muted jr-small">${esc(when(a.at))} · ${esc(a.by || '—')}${a.portal ? ` · ${esc(t('an.q.inPortal'))}` : ''}</span>
          <span>${esc(a.text)}</span></li>`).join('')}</ul>` : '';
      const ev = x.kind === 'tax' || x.kind === 'regbook' ? evBlock('field', { plate: x.plate })
        : x.plate || x.msgId ? evBlock('status', { plate: x.plate, msgId: x.msgId }) : '';
      const msg = st.msg?.q === id ? `<p class="md-status${st.msg.error ? ' is-error' : ''}" role="status">${esc(st.msg.text)}</p>` : '';
      return `<div class="an-det an-q">
        <p class="an-hyp__q">💬 ${esc(x.plate ? `#${x.plate}` : t('an.b.groupQ'))}${x.what ? ` · ${esc(x.what)}` : ''}</p>
        ${ctxLine ? `<p class="jr-small">${esc(ctxLine)}</p>` : ''}
        <p class="an-ev__h">🔎 ${esc(t('an.q.asked'))}</p>
        <p class="an-det__text">${esc(x.text)}</p>
        ${rep}
        ${dl([
          [t('an.c.state'), `${Q_ICON[x.state] || ''} ${tOr(`an.qs.${x.state}`, x.state)}`],
          [t('an.c.when'), when(x.at)],
          x.answer ? [t('an.c.answer'), x.answer] : null,
          x.tries ? [t('an.c.tries'), String(x.tries)] : null,
          x.task ? [t('an.c.task'), `T-${x.task}`] : null
        ])}
        ${thread}
        ${open ? qAnswer(x, dis) : ''}
        ${msg}
        ${ev}
      </div>`;
    }

    /** Кнопки ответа по виду вопроса — тот же разбор, что у ответа в группе */
    function qAnswer(x, dis) {
      const id = x.id;
      const b = (act, label, need = '', cls = 'btn btn--small') => `<button type="button" class="${cls}" data-an-qans="${id}" data-act="${act}"${need ? ` data-need="${need}"` : ''}${dis}>${esc(label)}</button>`;
      const date = (ph) => `<input type="date" data-an-keep="qd:${id}" value="${kept(`qd:${id}`)}" aria-label="${esc(ph)}">`;
      let body = '';
      if (x.kind === 'fresh' || x.kind === 'msg') {
        body = `<textarea rows="3" maxlength="1000" data-an-keep="qt:${id}" placeholder="${esc(t('an.q.textPh'))}">${kept(`qt:${id}`)}</textarea>
          <div class="an-q__row">${b('text', `✍️ ${t('an.q.addText')}`, 'text', 'btn btn--small btn--primary')}</div>`;
      } else if (x.kind === 'overdue') {
        body = `<div class="an-q__row">${b('returned', `✅ ${t('an.q.returned')}`, '', 'btn btn--small btn--primary')}</div>
          <div class="an-q__row">${date(t('an.q.extendedTo'))}${b('extended', `📅 ${t('an.q.extendedTo')}`, 'date')}</div>`;
      } else if (x.kind === 'notissued') {
        // «✖ Отменили» — Аналитик сам отменит бронь; почему (и вернули ли предоплату) — в поле рядом
        body = `<div class="an-q__row">${date(t('an.q.issuedOn'))}${b('issued', `✅ ${t('an.q.issued')}`, 'opt', 'btn btn--small btn--primary')}${b('new_date', `📅 ${t('an.q.newDate')}`, 'date')}</div>
          <div class="an-q__row"><input type="text" maxlength="300" data-an-keep="qt:${id}" value="${kept(`qt:${id}`)}" placeholder="${esc(t('an.q.whyPh'))}" aria-label="${esc(t('an.q.whyPh'))}">${b('cancelled', `✖ ${t('an.q.cancelled')}`, 'why')}</div>
          <p class="muted jr-small">${esc(t('an.q.issuedHint'))}</p>`;
      } else if (x.kind === 'swap') {
        body = `<div class="an-q__row">${b('yes', `✅ ${t('an.q.swapYes')}`, '', 'btn btn--small btn--primary')}${b('no', `✖ ${t('an.q.swapNo')}`)}</div>`;
      } else if (x.kind === 'wsext') {
        body = `<div class="an-q__row">${b('yes', `🟧 ${t('an.q.wsYes')}`)}${b('no', `🟦 ${t('an.q.wsNo')}`)}</div>`;
      } else if (x.kind === 'repair_date' || x.kind === 'repair_late' || x.kind === 'repair_ready') {
        body = `<div class="an-q__row">${date(t('an.q.repairUntil'))}${b('until', `📅 ${t('an.q.repairUntil')}`, 'date', 'btn btn--small btn--primary')}${b('done', `✅ ${t('an.q.repairDone')}`)}</div>`;
      } else if (x.kind === 'tax') {
        body = `<div class="an-q__row">${date(t('an.q.taxNew'))}${b('date', `📅 ${t('an.q.taxNew')}`, 'date', 'btn btn--small btn--primary')}${b('not_yet', `⏳ ${t('an.q.notYet')}`)}</div>`;
      } else if (x.kind === 'noplate') {
        // Бронь без госномера: свободные на даты брони машины этой модели — кнопками, другая — по госномеру
        const chips = (x.free?.free || []).map((p) => `<button type="button" class="btn btn--small" data-an-qans="${id}" data-act="plate" data-plate="${esc(p)}"${dis}>🚗 #${esc(p)}</button>`).join('');
        body = `<div class="an-q__row">${chips}<input type="text" inputmode="numeric" maxlength="8" placeholder="#1234" data-an-keep="qp:${id}" value="${kept(`qp:${id}`)}" aria-label="${esc(t('ov.pickOther'))}">${b('plate', `✅ ${t('ov.pickOk')}`, 'plate', 'btn btn--small btn--primary')}</div>
          <p class="muted jr-small">${esc(t('an.q.noPlateHint'))}</p>`;
      } else if (x.kind === 'regbooks') {
        return `<p class="muted jr-small">${esc(t('an.q.regbooksHint'))}</p>`;
      } else if (x.kind === 'year') {
        return `<p class="muted jr-small">${esc(t('an.q.yearHint'))}</p>`;
      } else if (x.kind === 'regbook') {
        body = `<div class="an-q__row">${b('none', `🚫 ${t('an.q.noBook')}`)}</div>
          <p class="muted jr-small">${esc(t('an.q.regbookHint'))}</p>`;
      } else if (x.kind === 'hyp' && x.hypId) {
        body = `<div class="an-q__row"><button type="button" class="btn btn--small btn--primary" data-an-card="hyp:${x.hypId}">❓ ${esc(t('an.q.openHyp'))}</button></div>`;
      }
      return `<div class="an-q__ans">
        <p class="an-ev__h">🙋 ${esc(t('an.q.know'))}</p>
        ${body}
        <div class="an-q__row">${b('drop', `🚫 ${t('an.q.drop')}`)}</div>
      </div>`;
    }

    /* ---------------------------------------- Вывод Аналитика (вариант 2) */

    const SRC_ICON = { group: '💬', portal: '🟦', acc: '📒', doc: '📄', ws: '🟧', req: '📨', fin: '💵', answer: '🗨', note: '✍️', money: '💰', book: '📙' };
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
      if (f.k === 'money') return [f.what ? t(`an.rs.money.${f.what}`) : '', thb(f.thb), f.who, qt(f.note, 80)].filter(Boolean).join(' · ');
      if (f.k === 'expense') return [thb(f.thb), catName(f.category), f.who, qt(f.note, 80)].filter(Boolean).join(' · ');
      if (f.k === 'sum') return `${srcName(f.sumOf)}: ${thb(f.thb)}`;
      if (f.k === 'value') return `${fieldName(f.field)} = ${fieldValue(f.field, f.value)} (${fromName(f.from)})`;
      if (f.k === 'doc') return t(f.kind === 'return' ? 'an.rs.docReturn' : 'an.rs.docContract', { n: f.number || '—' });
      if (f.k === 'acc') return `${f.mine ? '👉 ' : ''}${qt(f.text, 100)}${f.thb !== null && f.thb !== undefined ? ` — ${thb(f.thb)}` : ''}`;
      if (f.k === 'cash') return [`#${f.plate}`, f.purpose, `${f.income ? '+' : '−'}${thb(f.income || f.expense)}`, f.client, qt(f.text, 80), f.same ? t('an.rs.sameSum') : ''].filter(Boolean).join(' · ');
      if (f.k === 'card') return [plateCar(f), f.status ? statusName(f.status) : '', f.busy, f.wsModel ? quote(f.wsModel) : ''].filter(Boolean).join(' · ');
      if (f.k === 'similar') return t('an.fl.simF', { car: plateCar(f) }) + (f.typo ? ` · ${t('an.fl.typo')}` : '');
      if (f.k === 'newplate') return t('an.fl.newPlate', { plate: `#${f.plate || '?'}`, list: whyWords(f.why) });
      if (f.k === 'events') return t('an.fl.events', { n: f.n });
      if (f.k === 'count') return t('an.fl.msgs', { n30: f.n30, n90: f.n90 }) + (f.by === 'model' ? ` ${t('an.fl.byModel')}` : f.by === 'newplate' ? ` ${t('an.fl.byNewPlate')}` : '');
      if (f.k === 'twins') return t('an.fl.twins', { list: f.plates });
      if (f.k === 'said') return t('an.fl.said', { portal: f.model, p: f.portal, ws: f.wsModel, w: f.ws });
      if (f.k === 'rec') return `${t(f.side === 'ai' ? 'an.obs.recAi' : 'an.obs.recObs')}: ${recText(f.rec, f.diff)}${f.why ? ` — ${f.why}` : ''}`;
      if (f.k === 'datecheck') return dateTypoText(f);
      // Как ИИ понял сообщение — словами из самого вопроса (у факта для ИИ — английский текст)
      if (f.k === 'act') return `${t('an.obs.recAi')}${f.why ? `: ${f.why}` : ''}`;
      if (f.k === 'agent') return t('an.act.agentWhy', { name: f.name, list: String(f.reasons || '').split(', ').map((r) => tOr(`an.agw.${r.replace(/:.*/, '')}`, r)).join(', ') });
      if (f.k === 'free') return t('an.act.free', { car: plateCar(f), x: dates(f.from, f.to) }) + (f.same ? ` · ${t('an.act.same')}` : '');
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
        q = sv.mode === 'ws_booking' ? t('an.q.wsBook', { car: car(x), dates: dates(bkDay(x.from), bkDay(x.to || x.seen)) })
          : sv.mode === 'ws_rent' ? t(x.ended ? 'an.q.wsRentOver' : 'an.q.wsRent', { car: car(x), dates: dates(x.fromOpen ? null : bkDay(x.from), x.to ? bkDay(x.to) : null) })
          : sv.mode === 'rent_nodate' ? t('an.q.rentNoDate', { car: car(x), from: day(bkDay(x.rentFrom)), until: day(bkDay(x.wsUntil)) })
          : sv.mode === 'booking_dates' ? t('an.q.bookDates', { car: car(x) })
            : sv.mode === 'book_overlap' && x.type === 'rent' && x.case === 'noshow'
              ? t('an.q.bookNoShow', { car: car(x), at: bkDay(x.a?.from) ? day(bkDay(x.a.from)) : '', to: bkDay(x.a?.to) ? day(bkDay(x.a.to)) : '…', x: dates(bkDay(x.b?.from), bkDay(x.b?.to)) })
              : sv.mode === 'book_overlap' && x.case === 'moved' && !x.a ? t('an.q.bookMovedRepeat', { car: car(x), x: dates(bkDay(x.b?.from), bkDay(x.b?.to)), to: x.elsewhere?.plate ? `#${x.elsewhere.plate}` : '—' })
              : sv.mode === 'book_overlap' && x.case === 'twin' ? t('an.q.bookTwin', { car: car(x), x: dates(bkDay(x.a?.from), bkDay(x.a?.to)) })
              : sv.mode === 'book_overlap' && x.case === 'swap' ? t('an.q.bookSwap', { car: car(x), x: dates(bkDay(x.b?.from), bkDay(x.b?.to)), to: `#${x.swap?.plate || '—'}` })
              : sv.mode === 'book_overlap' && x.case === 'clash' ? t('an.q.bookClash', { car: car(x) })
              : sv.mode === 'book_overlap' ? t(x.type === 'rent' ? 'an.q.bookOverRent' : 'an.q.bookOver', { car: car(x) })
              : t('an.q.statusNow', { car: car(x) });
        opts = sv.options.map((o) => [o.key, statusWords(o), sv.best === o.key]);
        sums = overlapPair(x) + statusBlock(sv);
      } else if (h.kind === 'status') {
        q = t('an.q.status', { car: car(x), portal: statusName(x.portalStatus), ws: statusName(x.wsStatus) });
        opts = [['portal', t('an.q.portal'), x.best === 'portal'], ['ws', t('an.q.ws'), x.best === 'ws']];
      } else if (h.kind === 'field' && x.photo && x.mode === 'which') {
        // Техпаспорт с другим госномером, чем в отчёте: чей он
        q = t('an.q.photoWhich', { plate: x.bookPlate || '—' });
        opts = [...(x.values || []).map((v) => [String(v.value), v.note || String(v.value), String(x.best) === String(v.value)]), ['none', t('an.q.photoWhichNone'), false]];
      } else if (h.kind === 'field' && x.photo && x.overwrite) {
        // В карточке так, на фото так (пробег: в тексте отчёта так, на фото так)
        q = x.field === 'mileage' && x.textKm ? t('an.q.photoKm', { car: car(x), text: fieldValue('mileage', x.textKm), photo: fieldValue('mileage', x.value) })
          : x.jump || x.lower ? t(x.lower ? 'an.q.photoLower' : 'an.q.photoJump', { car: car(x), card: fieldValue('mileage', x.old), photo: fieldValue('mileage', x.value) })
            : t('an.q.photoFix', { car: car(x), field: fieldName(x.field), card: fieldValue(x.field, x.old), photo: fieldValue(x.field, x.value) });
        opts = [...(x.values || []).filter((v) => String(v.value) !== '').map((v) => [String(v.value), `${fieldValue(x.field, v.value)} — ${fromName(v.from)}${v.note ? ` ${quote(v.note)}` : ''}`, String(x.best) === String(v.value)]),
          ['none', t('an.q.photoNone'), false]];
      } else if (h.kind === 'field' && x.photo) {
        // С фото, но не уверен (плохо видно, госномера на техпаспорте нет) — верно ли прочитал
        q = x.field === 'mileage' && Number(x.old) > 0 ? t('an.q.photoMore', { car: car(x), card: fieldValue('mileage', x.old), photo: fieldValue('mileage', x.value) })
          : t('an.q.photoFill', { car: car(x), field: fieldName(x.field) });
        opts = [...(x.values || []).map((v) => [String(v.value), `${fieldValue(x.field, v.value)} — ${fromName(v.from)}${v.note ? ` ${quote(v.note)}` : ''}`, String(x.best) === String(v.value)]),
          ['none', t('an.q.photoNone'), false]];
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
      // Фото рабочей группы, с которого прочитано, — сразу в вопросе (открывается крупно)
      if (h.kind === 'field' && x.photo?.mediaId && window.WaMedia) {
        sums = `<p class="an-qphoto" data-zoom-group><img data-zoom src="${esc(window.WaMedia.small(x.photo.mediaId))}" data-full="${esc(window.WaMedia.url(x.photo.mediaId))}" alt="" loading="lazy"></p>${sums}`;
      }
      if (h.kind === 'fleet') {
        const nm = plateCar(x);
        q = x.mode === 'model' ? t('an.q.fleetModel', { car: nm, portal: x.model || '—', ws: x.wsModel || '—' })
          : x.mode === 'plate' ? t('an.q.fleetPlate', { car: nm, plate: `#${x.newPlate || '?'}` })
            : t(x.mode === 'nows' ? 'an.q.fleetNows' : 'an.q.fleetNosheet', { car: nm });
        opts = (x.options || []).map((k) => [k, fleetOpt(x, k), x.best === k]);
        sums = fleetBlock(x);
      }
      if (h.kind === 'obs') {
        q = t('an.q.obs', { at: when(x.ts) });
        opts = x.dateTypo?.impossible ? x.dateTypo.options.map((_, i) => [i ? `alt${i}` : 'fix', obsPick(x, i ? `alt${i}` : 'fix'), false])
          : [['fix', obsPick(x, 'fix'), true], ['keep', obsPick(x, 'keep'), false]];
        sums = obsBlock(x);
      }
      if (h.kind === 'twin') {
        q = t('an.q.twin', twinVars(x));
        opts = [['same', t('an.q.twinSame'), true], ['apart', t('an.q.twinApart'), false]];
        sums = twinBlock(x);
      }
      if (h.kind === 'invpay') {
        q = t('an.q.invpay', { sum: thb(x.pay?.thb), day: day(x.pay?.day) });
        opts = [...(x.people || []).map((p) => [String(p.id), `📈 ${p.name}${p.plates?.length ? ` · ${p.plates.map((n) => `#${n}`).join(', ')}` : ''}`, String(x.best) === String(p.id)]), ['none', t('an.q.invpayNone'), false]];
        sums = x.pay?.text ? `<p class="muted jr-small an-twtext">«${esc(x.pay.text)}»</p>` : '';
      }
      if (h.kind === 'cash' && x.mode === 'repair_cost') {
        // Ремонт закончился, расхода нет: «Были» — окно «＋ Операция» с этой машиной, «Не было» — в карточке ремонта «без затрат»
        q = t('an.q.repairCost', { car: car(x) || '—', from: day(x.from), to: day(x.to) });
        opts = [['yes', t('an.q.repairCostYes'), false], ['no', t('an.q.repairCostNo'), false]];
      } else if (h.kind === 'cash') {
        q = t('an.q.cash', { at: when(x.ts) });
        opts = [['yes', t('an.q.cashYes', { x: actText('cash', x) }), true], ['no', t('an.q.cashNo'), false]];
        sums = msgBlock(x);
      }
      if (h.kind === 'act') {
        if (x.mode === 'agent') {
          q = t('an.q.agent', { car: car(x) || '—', x: dates(x.from, x.to) });
          const list = x.agents || (x.agentId ? [{ id: x.agentId, name: x.agentName, reasons: x.reasons }] : []);
          opts = [...list.map((a) => [String(a.id), `🤝 ${a.name}`, String(x.best) === String(a.id)]), ['none', t('an.q.agentNone'), x.best === 'none']];
          const why = list.filter((a) => a.reasons?.length).map((a) => `🤝 ${t('an.act.agentWhy', { name: a.name, list: a.reasons.map((r) => tOr(`an.agw.${r.replace(/:.*/, '')}`, r)).join(', ') })}`);
          sums = `<ul class="an-flist">${[`💬 ${[x.author, x.hint ? quote(x.hint) : ''].filter(Boolean).join(': ') || t('an.q.agentNoHint')}`, ...why].map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`;
        } else if (x.mode === 'repair_overlap') {
          q = t('an.q.overlap', { car: car(x), until: day(x.until), what: t(x.what === 'rent' ? 'an.act.rent' : 'an.act.booking'), x: dates(x.from, x.to) });
          opts = [...(x.variants || []).map((v) => [`move:${v.plate}`, t('an.q.overlapMove', { car: car(v) }) + (v.same ? '' : ` (${t('an.act.similar')})`), x.best === `move:${v.plate}`]),
            ...(x.shortUntil ? [['shorten', t('an.q.overlapShort', { d: day(x.shortUntil) }), x.best === 'shorten']] : []),
            ['self', t('an.q.overlapSelf'), x.best === 'self']];
        } else {
          q = t('an.q.act', { at: when(x.ts) });
          opts = [['yes', t('an.q.actYes', { x: actText('act', x) }), true], ['no', t('an.q.actNo'), false]];
          sums = msgBlock(x);
        }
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
      if (h.kind === 'field' && x.mode === 'which') {
        return nothing ? t('an.chg.photoWhichNone') : t('an.chg.photoWhich', { car: (x.values || []).find((v) => String(v.value) === pick)?.note || pick });
      }
      if (h.kind === 'field') return nothing ? t('an.chg.fieldNone') : t('an.chg.field', { field: fieldName(x.field), value: fieldValue(x.field, pick) });
      if (h.kind === 'pay') return nothing ? t('an.chg.payNone') : t('an.chg.pay', { rental: rentLine((x.rentals || []).find((r) => r.key === pick) || {}) });
      if (h.kind === 'expense') return nothing ? t('an.chg.expNone') : t('an.chg.expense', { car: car((x.cars || []).find((c) => String(c.vehicleId) === pick) || {}) });
      if (h.kind === 'money') return nothing ? t('an.chg.moneyOk') : t('an.chg.money', { src: srcName(pick), sum: thb(srcSum(x, pick)) });
      if (h.kind === 'fleet') {
        const key = String(pick || 'none').startsWith('same:') ? 'same' : String(pick || 'none');
        return t(`an.chg.fl.${key}`, { car: plateCar(x), model: x.card?.clientModel || x.model || '', plate: x.newPlate ? `#${x.newPlate}` : '' });
      }
      if (h.kind === 'obs') return pick === 'keep' ? (x.typo?.swap ? obsPick(x, pick) : t('an.chg.obsKeep')) : t('an.chg.obs', { rec: recText(x.fix, x.diff) });
      if (x.mode === 'repair_cost') return t(pick === 'no' ? 'an.chg.repairCostNo' : 'an.chg.repairCost');
      if (h.kind === 'cash') return nothing ? t('an.chg.cashNo') : t('an.chg.cash');
      if (h.kind === 'twin') return pick === 'apart' ? t('an.chg.twinApart') : t('an.chg.twinSame', twinVars(x));
      if (h.kind === 'invpay') return nothing ? t('an.chg.invpayNone') : t('an.chg.invpay', { sum: thb(x.pay?.thb), name: (x.people || []).find((p) => String(p.id) === pick)?.name || '—' });
      if (h.kind === 'act') {
        if (x.mode === 'agent') return pick === 'none' ? t('an.chg.agentNone') : t('an.chg.agent', { name: ((x.agents || []).find((a) => String(a.id) === pick) || { name: x.agentName || pick }).name });
        if (x.mode === 'repair_overlap') {
          if (pick === 'self') return t('an.chg.overlapSelf');
          if (pick === 'shorten') return t('an.chg.overlapShort', { d: day(x.shortUntil) });
          return t('an.chg.overlapMove', { plate: `#${String(pick).slice(5)}` });
        }
        return nothing ? t('an.chg.actNo') : tOr(`an.chg.act.${x.mode}`, actText('act', x), { car: car(x), until: day(x.until) });
      }
      return '';
    }

    /** Что сделает «Да» у варианта статуса */
    function statusChange(o) {
      if (o.act === 'portal') return t('an.chg.stPortal');
      if (o.act === 'ws') return t('an.chg.stWs', { status: statusWords(o) });
      if (o.act === 'end_service') return t('an.chg.stEnd', { at: atText(o.from) });
      if (o.act === 'no_booking') return t('an.chg.stNoBook');
      if (o.act === 'book_portal') return t('an.chg.bookPortal', { x: dates(bkDay(o.from), bkDay(o.to)) });
      if (['b_none', 'b_noshow', 'b_moved', 'b_cancel'].includes(o.status) && o.op) return t('an.chg.bookCancelOp');
      if (o.act === 'book_twin') return t('an.chg.bookTwin');
      if (o.act === 'book_swap') return t('an.chg.bookSwap', { x: dates(bkDay(o.from), bkDay(o.to)), to: `#${o.plate}` });
      if (o.act === 'book_plate') return t('an.chg.bookPlate', { x: dates(bkDay(o.from), bkDay(o.to)), to: `#${o.plate}` });
      if (o.act === 'book_combo') return t('an.chg.bookCombo', { a: `#${o.segs?.[0]?.plate || '?'}`, b: `#${o.segs?.[1]?.plate || '?'}` });
      if (o.status === 'b_pick') return t('an.chg.bookPick');
      if (o.status === 'b_back') return t('an.chg.bookBack', { to: `#${o.plate}` });
      if (o.act === 'book_dropped') return t('an.chg.bookDropped', { x: dates(bkDay(o.from), bkDay(o.to)) });
      if (o.act === 'book_noshow') return t('an.chg.bookNoShow', { x: dates(bkDay(o.from), bkDay(o.to)) });
      if (o.act === 'book_moved') return t('an.chg.bookMoved', { x: dates(bkDay(o.from), bkDay(o.to)), to: o.elsewhere?.plate ? `#${o.elsewhere.plate}` : '—' });
      if (o.act === 'book_cancel') return t('an.chg.bookCancel', { x: dates(bkDay(o.from), bkDay(o.to)) });
      if (o.act === 'book_move') return t('an.chg.bookMove', { x: dates(bkDay(o.from), bkDay(o.to)) }) + (o.sum ? ` ${t('an.chg.bookSum')}` : '');
      if (o.act === 'book_done') return t('an.chg.bookDone');
      if (o.act === 'book_dup') return t('an.chg.bookDup', { x: o.dup ? dates(bkDay(o.dup.from), bkDay(o.dup.to)) : '' });
      if (o.act === 'book_other') return t('an.chg.bookOther');
      if (o.act === 'rent_until') return t('an.chg.rentUntil', { d: day(bkDay(o.to)) });
      if (o.act === 'card') return t('an.chg.card');
      if (o.act === 'shot') return t('an.chg.shot');
      if (o.act === 'no_rent') return t('an.chg.noRent');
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
      // «✏️ Другая дата» — карточка техники (там «Изменить» у аренды), ответ не записываем: вопрос снимется сам
      const other = m.opts.filter((o) => o[0] !== pick).map(([a, label]) => (statusOpt(h, a)?.act === 'card'
        ? `<button type="button" class="btn btn--small" data-an-car="${esc(h.data.plate || '')}"${dis}>${esc(label)}</button>`
        : statusOpt(h, a)?.act === 'shot' ? shotBtn(h, label, '')
        : `<button type="button" class="btn btn--small" ${h.kind === 'cash' && a === 'yes' ? 'data-an-cash' : statusOpt(h, a)?.act === 'form' ? 'data-an-form' : 'data-an-decide'}="${id}" data-an-answer="${esc(a)}" data-an-no="1"${dis}>${esc(label)}</button>`)).join('')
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

    /** «Да, внести по скриншоту»: окно «📥 Перенос из Автопроката» сразу на этой аренде (wsimport.js) */
    const shotBtn = (h, label, cls) => `<button type="button" class="btn btn--small${cls}" data-wsi-open="${esc(h.data.plate || '')}" data-wsi-from="${esc(h.data.from || '')}"${st.busy ? ' disabled' : ''}>${esc(label)}</button>`;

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
      const yesOk = NOTHING.has(pick) || (h.kind === 'obs' && pick === 'keep')
        || (h.kind === 'status' && (pick === 'portal' || ['portal', 'no_booking', 'book_portal', 'book_other'].includes(so?.act)));
      const yesForm = so?.act === 'form';
      // Деньги из сообщения: «Внести» — окно «＋ Операция» с суммой; сохранили — вопрос закрыт
      const yesCash = h.kind === 'cash' && pick === 'yes';
      const checkOpen = st.check.has(h.id);
      const noOpen = st.no.has(h.id);
      const acts = `<div class="an-btns an-rs__acts">
        ${so?.act === 'shot' ? shotBtn(h, `📷 ${t('an.rs.yesShot')}`, ' btn--primary') : `<button type="button" class="btn btn--small btn--primary" ${yesCash ? 'data-an-cash' : yesForm ? 'data-an-form' : 'data-an-decide'}="${id}" data-an-answer="${esc(pick)}" title="${esc(m.label(pick))}"${dis}>✅ ${esc(t(yesCash ? 'an.rs.yesCash' : yesForm ? 'an.rs.yesForm' : yesOk ? 'an.rs.yesOk' : 'an.rs.yes'))}</button>`}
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
        <p class="an-hyp__q"><span class="an-item__icon">${iconOf(HYP_ICON, h.kind, h.data)}</span> ${esc(m.q)}</p>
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

    /** Ответ на вопрос — словами (у денег ответ — ключ аренды или номер машины) */
    function answerText(h) {
      const a = h.answer;
      const x = h.data || {};
      if (h.kind === 'pay') return a === 'none' ? t('an.q.payNone') : rentLine((x.rentals || []).find((r) => r.key === a) || { plate: a });
      if (h.kind === 'expense') return a === 'none' ? t('an.q.expNone') : car((x.cars || []).find((c) => String(c.vehicleId) === a) || {}) || a;
      if (h.kind === 'money') return a === 'ok' ? t('an.q.mOk') : t('an.q.mPick', { src: srcName(a), sum: thb(srcSum(x, a)) });
      if (h.kind === 'status' && BOOK_MODES.has(x.mode)) {
        // Брони: ответ — вариант словами (даты, «две брони», «выполнена», «дубль»)
        const o = (h.status?.options || []).find((v) => v.key === a);
        return `${car(x)}: ${o ? statusWords(o) : tOr(`an.bk.${a}`, a)}${x.applied?.form ? ` · ${t('an.st.viaForm')}` : ''}`;
      }
      if (h.kind === 'status') {
        // Старые ответы «portal» / «ws»; новые — статус словами (окно портала — с пометкой)
        const what = a === 'portal' ? t('an.q.portal') : a === 'ws' ? t('an.q.ws') : a === 'none' ? `${ST_ICON.none} ${t('an.st.none')}` : `${ST_ICON[a] || ''} ${tOr(`an.st.${a}`, statusName(a))}`;
        return `${car(x)}: ${what}${x.applied?.form ? ` · ${t('an.st.viaForm')}` : ''}`;
      }
      if (h.kind === 'fleet') return `${plateCar(x)}: ${fleetOpt(x, a)}`;
      if (h.kind === 'obs') return obsPick(x, a);
      if (x.mode === 'repair_cost') return `${car(x)}: ${t(a === 'yes' ? 'an.q.repairCostYes' : 'an.q.repairCostNo')}`;
      if (h.kind === 'cash') return a === 'yes' ? t('an.q.cashDone', { x: actText('cash', x) }) : t('an.q.cashNo');
      if (h.kind === 'twin') return a === 'apart' ? t('an.q.twinApart') : t('an.q.twinSame');
      if (h.kind === 'invpay') return a === 'none' ? t('an.q.invpayNone') : `📈 ${(x.people || []).find((p) => String(p.id) === a)?.name || a}`;
      if (h.kind === 'act') {
        const m = hypModel(h);
        return a === 'no' ? t('an.q.actNo') : m.label(a);
      }
      return a === 'none' || a === 'no' ? t('an.q.no') : a;
    }

    /** Короткое «Почему» у того, что Аналитик сделал сам: по правилу, без ИИ */
    function autoWhy(a) {
      const d = a.data || {};
      if (a.kind === 'link') return d.why?.length ? t('an.rs.auto.match', { list: whyText(d.why) }) : '';
      if (a.kind === 'replaced') return t(d.dup ? 'an.rs.auto.dupentry' : 'an.rs.auto.replaced', { by: d.by || '—', at: atText(d.at), nextAt: atText(d.next?.at) });
      if (a.kind === 'merge') return t('an.rs.auto.merge', { main: `#${d.mainId}` });
      if (a.kind === 'status' && d.mode === 'service_done' && d.why === 'rent') {
        const src = t(`an.end.${d.endSrc}`) + (d.text ? ` — ${quote(d.text)}` : d.endSrc === 'job' && d.jobId ? ` S-${d.jobId}` : '');
        return t('an.rs.auto.svcRent', { num: d.rent?.num ? `№ ${d.rent.num}` : '', rent: atText(d.rent?.from), sum: thb(d.rent?.paid), src });
      }
      if (a.kind === 'status' && d.mode === 'book_overlap' && d.case === 'twin') return t('an.rs.auto.twin', { nick: d.nick ? `@${d.nick}` : '—' });
      if (a.kind === 'status' && d.mode === 'rent_stale') return t('an.rs.auto.rentStale', { d: dShort(d.until), n: d.days ?? '—' });
      if (a.kind === 'status' && d.mode === 'money_return') return t('an.rs.auto.moneyReturn', { at: atText(d.refund?.at), sum: d.refund ? money(d.refund.amount, d.refund.currency) : '—' });
      if (a.kind === 'status' && d.mode === 'service_done') return t('an.rs.auto.svcDone', { text: quote(d.text) });
      if (a.kind === 'status' && d.mode === 'booking_dates') {
        return d.group ? t(d.moved ? 'an.rs.auto.bookWs' : 'an.rs.auto.bookPortal', { text: quote(d.group.text), at: atText(d.group.at) }) : '';
      }
      if (a.kind === 'status') return t(d.src === 'group' ? 'an.rs.auto.group' : 'an.rs.auto.portal');
      if (a.kind === 'field') return d.from ? t('an.rs.auto.from', { from: fromName(d.from) }) : '';
      if (a.kind === 'obs' && d.typo) return typoText(d.typo);
      if (a.kind === 'obs' && d.dateTypo) return dateTypoText(d.dateTypo);
      if (a.kind === 'obs') return d.aiWhy ? t('an.rs.auto.obs', { why: d.aiWhy, pct: d.aiConf ?? a.confidence }) : '';
      if (a.kind === 'act' && d.mode === 'agent') return d.reasons?.length ? t('an.rs.auto.agent', { list: d.reasons.map((r) => tOr(`an.agw.${r.replace(/:.*/, '')}`, r)).join(', ') }) : '';
      if (a.kind === 'act' && d.src === 'group_date') return t('an.rs.auto.repairGroup', { text: quote(d.text) });
      if (a.kind === 'wsimport') return t(d.kind === 'rent' ? 'an.rs.auto.wsimportRent' : 'an.rs.auto.wsimport');
      if (a.kind === 'bookans' && d.mode === 'issued') return t(`an.rs.auto.issued.${d.src}`, { x: d.wsFrom ? dates(bkDay(d.wsFrom), bkDay(d.wsTo)) : '—', at: d.at ? atText(d.at) : '—' });
      if (a.kind === 'bookans' && d.mode === 'stale') return t(`an.rs.auto.stale.${d.why}`, { car: d.other?.plate ? `#${d.other.plate}` : '—', at: d.other?.from ? dShort(d.other.from) : atText(d.freedAt), who: d.freedBy || '—', n: d.days ?? '—' });
      if (a.kind === 'bookans' && d.mode === 'ws_rent') return t('an.rs.auto.wsRent', { who: d.by || '—', text: quote(d.answer) });
      if (a.kind === 'bookans') return t(d.mode === 'move' ? 'an.rs.auto.bookAnsMove' : d.where === 'message' ? 'an.rs.auto.bookMsgCancel' : 'an.rs.auto.bookAnsCancel', { who: d.by || '—', text: quote(d.answer) });
      if (a.kind === 'act') return t('an.rs.auto.act', { text: quote(d.text), why: d.aiWhy || '', pct: d.aiConf ?? a.confidence });
      const list = d.why || d.rental?.why;
      return list?.length ? t('an.rs.auto.match', { list: whyText(list) }) : '';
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
          <button type="button" class="btn btn--small" data-goto="access">🔐 ${esc(t('an.rights'))}</button>
        </div>
      </section>`;
    }

    /* ----------------------------------------------------------- События */

    const ERR = { gone: 'an.err.gone', already_decided: 'an.err.decided', bad_threshold: 'an.err.threshold', analyst_off: 'an.err.off', not_applied: 'an.err.gone',
      questions_off: 'an.err.questionsOff', no_group: 'an.err.noGroup', empty: 'an.err.empty', bad_how: 'an.err.other',
      not_open: 'an.err.decided', not_found: 'an.err.gone', text_required: 'an.q.needText', cancel_not_clear: 'an.q.cancelNotClear', date_required: 'an.q.needDate', no_vehicle: 'an.st.noCar',
      busy: 'ov.pickErr.busy', unknown_plate: 'ov.pickErr.unknown_plate', has_plate: 'ov.pickErr.has_plate' };

    /** Ответ на вопрос группы из портала */
    function answerQ(btn) {
      const id = Number(btn.dataset.anQans);
      const action = btn.dataset.act;
      const body = { id, action };
      const val = (k) => String(document.querySelector(`[data-an-keep="${k}:${id}"]`)?.value || '').trim();
      const fail = (k) => { st.msg = { error: true, text: t(k), q: id }; rr(); };
      if (btn.dataset.need === 'text') {
        body.text = val('qt');
        if (!body.text) return fail('an.q.needText');
      }
      // Отменили: причина не обязательна — без неё «причина не названа»
      if (btn.dataset.need === 'why') {
        body.text = val('qt');
        if (!body.text) delete body.text;
      }
      if (btn.dataset.need === 'date' || btn.dataset.need === 'opt') {
        body.date = val('qd');
        if (btn.dataset.need === 'date' && !body.date) return fail('an.q.needDate');
        if (!body.date) delete body.date;
      }
      if (action === 'plate') {
        body.plate = btn.dataset.plate || val('qp').replace(/\D/g, '');
        if (!body.plate) return fail('ov.pickEmpty');
      }
      if (action === 'drop' && !window.confirm(t('an.q.dropAsk'))) return;
      act('qans', '/analyst/question', body, (r) => (r.missing?.length ? t('an.q.still', { x: r.missing.map((k) => tOr(`an.q.miss.${k}`, k)).join(', ') })
        : r.result === 'followup' ? t('an.q.followup') : action === 'drop' ? t('an.q.dropped')
          : r.result === 'done' && action === 'cancelled' ? t('an.q.cancelDone') : r.result === 'done' && action === 'new_date' ? t('an.q.moveDone') : t('an.q.saved')), () => { st.keep.delete(`qt:${id}`); st.keep.delete(`qd:${id}`); st.keep.delete(`qp:${id}`); });
    }
    async function act(key, path, body, okText, onOk = null) {
      st.busy = key;
      st.msg = null;
      rr();
      try {
        const r = await api(path, { body: body || {} });
        if (onOk) onOk(r);
        // Ответ или «Отменить» в окне — окно закрывается («Обзор» обновляется)
        if (key === 'decide') modalDone('hyp', body.id);
        if (key === 'undo') modalDone('act', body.id);
        // Ответ на вопрос: всё ясно — окно закрывается; в отчёте ещё чего-то нет — остаётся открытым
        const qOpen = key === 'qans' && r?.missing?.length;
        if (key === 'qans' && !qOpen) modalDone('q', body.id);
        st.msg = { text: typeof okText === 'function' ? okText(r) : okText, q: qOpen ? body.id : null };
        st.ev.clear();
        // 🎯 Сумма неуверенности — пересчитать (ответ убирает деньги вопроса)
        ctx.unc?.refresh();
        await load();
      } catch (err) {
        const code = err?.code || err?.message || '';
        st.msg = { error: true, text: t(ERR[code] || 'an.err.other'), hyp: key === 'decide' ? body.id : null, q: key === 'qans' ? body.id : null };
      }
      st.busy = '';
      rr();
    }

    function onClick(event) {
      const el = event.target;
      if (ctx.unc && ctx.unc.onClick(event)) return true;
      if (ctx.learn && ctx.learn.onClick(event)) return true;
      if (el.closest('[data-an-apply]')) {
        if (!window.confirm(t('an.applyAsk', { n: st.data?.plan.length || 0 }))) return true;
        act('apply', '/analyst/apply', {}, (r) => t('an.applied', { n: r.applied || 0, skip: r.skipped || 0 }));
        return true;
      }
      const dec = el.closest('[data-an-decide]');
      if (dec) {
        const id = Number(dec.dataset.anDecide);
        const body = { id, answer: dec.dataset.anAnswer };
        // «Другая машина»: номер машины, на которую переносим бронь (решение 22.12)
        const hh = (st.data?.hypotheses || []).find((x) => x.id === id);
        if (body.answer === 'other' && hh?.data?.mode === 'book_overlap' && ['ahead', 'clash'].includes(hh.data.case)) {
          const plate = String(window.prompt(t('an.st.pickPlate')) || '').replace(/\D/g, '');
          if (!plate) return true;
          body.answer = `to:${plate}`;
        }
        // «Нет, по-другому»: причина — выбранная кнопка и свои слова
        if (dec.dataset.anNo) {
          const k = st.noWhy.get(id);
          const own = String(document.querySelector(`[data-an-keep="why:${id}"]`)?.value || '').trim();
          body.reason = [k ? t(`an.no.${k}`) : '', own].filter(Boolean).join(': ');
        }
        act('decide', '/analyst/decide', body, t('an.decidedOk'), () => { st.no.delete(id); st.check.delete(id); st.noWhy.delete(id); st.keep.delete(`why:${id}`); st.keep.delete(`note:${id}`); st.reason.delete(id); });
        return true;
      }
      const colBtn = el.closest('[data-an-col]');
      if (colBtn) { st.col = colBtn.dataset.anCol; rr(); scrollToCol(st.col); return true; }
      const fam = el.closest('[data-an-fam]');
      if (fam) { st.fam = fam.dataset.anFam; rr(); return true; }
      const colAll = el.closest('[data-an-colall]');
      if (colAll) {
        const k = colAll.dataset.anColall;
        if (st.colAll.has(k)) st.colAll.delete(k); else st.colAll.add(k);
        rr();
        return true;
      }
      const qa = el.closest('[data-an-qans]');
      if (qa) { answerQ(qa); return true; }
      const card = el.closest('[data-an-card]');
      if (card) {
        const [type, id] = card.dataset.anCard.split(':');
        openItem(type, Number(id), {}, true);
        return true;
      }
      // Блок «⚙ Настройки…»: открывает сам браузер, здесь — запомнить для перерисовки
      if (el.closest('[data-an-extra]')) { st.extraOpen = !st.extraOpen; return true; }
      const frm = el.closest('[data-an-form]');
      if (frm) { openForm(Number(frm.dataset.anForm), frm.dataset.anAnswer); return true; }
      const cash = el.closest('[data-an-cash]');
      if (cash) { openCash(Number(cash.dataset.anCash)); return true; }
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
      if (el.closest('[data-an-all]')) { st.jAll = !st.jAll; rr(); return true; }
      const miss = el.closest('[data-an-miss]');
      if (miss) {
        const f = miss.dataset.anMiss;
        if (st.open.has(f)) st.open.delete(f); else st.open.add(f);
        rr();
        return true;
      }
      const cal = el.closest('[data-an-cal]');
      if (cal) {
        // «Сегодня» — пустое «с» (окно вокруг сегодня), а не окно по дням вопроса
        st.evFrom.set(cal.dataset.anCal, cal.dataset.anCalTo || '');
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
      // «Брони нет» у брони из «＋ Операция»: отмена в «Операциях» (там предоплата), вопрос закроется сам
      if (['b_none', 'b_noshow', 'b_moved', 'b_cancel'].includes(o?.status) && o.op) {
        st.msg = { text: t('an.st.cancelInOps'), hyp: id };
        rr();
        ctx.openOpsCard?.(o.op, 'cancel');
        return;
      }
      if (o?.status === 'reserve' || o?.status === 'two') {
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
      // Причина для «Status update» в группе (окно смены статуса — для исправлений, причина обязательна)
      pre.reason = "answer to the Analyst's question";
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

    /** Деньги из сообщения группы: окно «＋ Операция» (расход или приход) с суммой, статьёй, машиной и текстом */
    function openCash(id) {
      const h = (st.data?.hypotheses || []).find((x) => x.id === id);
      if (!h || !ctx.openOp) return;
      const x = h.data;
      const key = x.dir === 'in' ? 'income' : 'expense';
      const note = x.mode === 'repair_cost' ? t('an.act.repair_cost', { car: car(x) || '—', from: day(x.from), to: day(x.to) })
        : `${t('an.cash.note')}: ${String(x.text || '').replace(/\s+/g, ' ').slice(0, 200)}`;
      st.msg = null;
      pendingForm = { id, answer: 'yes', at: Date.now() };
      ctx.openOp(key, { vehicleId: x.vehicleId || undefined,
        form: { [key]: { amount: String(x.amount || ''), currency: x.currency || 'THB', category: x.category || '', note, ...(x.day ? { date: x.day } : {}) } } });
    }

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

    /* ---------- Окно карточки (решение 13.12): вопрос, сделанное, решённое, вопрос в группе — из вкладки и из «Обзора» */

    // modal — { type: hyp|act|dec|q, id, title, detail, changed, inTab, extra, loading }:
    // title/detail — предупреждение «Обзора», из которого открыли; extra — действие с сервера, если его нет в списке
    let modal = null;
    const MODAL_TITLE = { hyp: 'an.m.title', act: 'an.m.act', dec: 'an.m.dec', q: 'an.m.q' };
    const COL_OF = { hyp: 'wait', dec: 'done', q: 'work' };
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
        if (event.target.closest('[data-an-mtab]')) {
          const x = modal && findItem(modal.type, modal.id);
          show(modal?.type === 'act' ? (x?.state === 'planned' ? 'work' : 'self') : COL_OF[modal?.type]);
          dlg.close();
          ctx.openTab?.();
          return;
        }
        onClick(event);
      });
      document.body.appendChild(dlg);
      return dlg;
    }
    /** Карточка по типу и номеру: из списков вкладки (сделанное давно — с сервера) */
    function findItem(type, id) {
      const d = st.data;
      if (!d) return null;
      if (type === 'hyp') return d.hypotheses.find((x) => x.id === id) || null;
      if (type === 'act') return d.journal.find((x) => x.id === id) || d.plan.find((x) => x.id === id) || (modal?.extra?.action?.id === id ? modal.extra.action : null);
      if (type === 'dec') return d.decided.find((x) => x.id === id) || null;
      if (type === 'q') return (d.questions?.list || []).find((x) => x.id === id) || null;
      return null;
    }
    function renderModal() {
      const dlg = document.getElementById('an-modal');
      if (!dlg || !modal) return;
      const x = findItem(modal.type, modal.id);
      const body = !st.data || modal.loading ? `<p class="empty">${esc(t(st.failed ? 'app.loadFailed' : 'app.loading'))}</p>`
        : !x ? `<p class="ok-line">${esc(t(modal.type === 'hyp' ? 'an.m.gone' : 'an.m.goneItem'))}</p>`
          : modal.type === 'hyp' ? `<ul class="an-list an-list--hyps">${hypCard(x)}</ul>`
            : modal.type === 'dec' ? decCard(x)
              : modal.type === 'q' ? qCard(x)
                : actCard(x, modal.extra?.question || null);
      const title = modal.type === 'act' && x?.state === 'planned' ? 'an.m.plan' : MODAL_TITLE[modal.type] || 'an.m.title';
      const top = dlg.scrollTop;
      dlg.innerHTML = `<div class="sheet__body an-m">
        <div class="sheet__head"><h2>🔎 ${esc(t(title))}</h2><button type="button" class="icon-btn icon-btn--plain" data-an-mclose aria-label="${esc(t('vh.close'))}">×</button></div>
        ${modal.title ? `<p class="an-m__warn"><b>⚠ ${esc(t('an.m.warn'))}:</b> ${esc(modal.title)}${modal.detail ? `<small class="muted">${esc(modal.detail)}</small>` : ''}</p>` : ''}
        ${body}
        ${modal.inTab || st.data?.limited ? '' : `<button type="button" class="an-link an-m__tab" data-an-mtab>🔎 ${esc(t('an.m.tab'))} ›</button>`}
      </div>`;
      dlg.scrollTop = top;
      scrollCals(dlg);
    }
    /** Открыть карточку окном: из вкладки (inTab) или из «Обзора» и окна ⚠ (с предупреждением сверху) */
    async function openItem(type, id, problem = {}, inTab = false) {
      if (!MODAL_TITLE[type]) return;
      const m = { type, id: Number(id), title: problem.title || '', detail: problem.detail || '', changed: false, inTab, extra: null, loading: false };
      modal = m;
      st.msg = null;
      const dlg = modalEl();
      renderModal();
      if (!dlg.open) dlg.showModal();
      if (!st.data || (type === 'hyp' && !findItem('hyp', m.id))) await load();
      if (modal !== m) return;
      // Сделанное давно, или по ответу в группе, которого уже нет в списке вопросов, — с сервера
      if (type === 'act' && st.data) {
        const a = findItem('act', m.id);
        const from = String(a?.data?.from || '');
        if (!a || (from.startsWith('answer:') && !questionOf(from))) {
          m.loading = true;
          renderModal();
          try { m.extra = await api(`/analyst/action?id=${m.id}`); } catch { /* окно скажет, что пункта нет */ }
          m.loading = false;
        }
      }
      if (modal === m) renderModal();
    }
    const openCard = (id, problem = {}) => openItem('hyp', id, problem);
    const openAction = (id, problem = {}) => openItem('act', id, problem);
    /** Ответ дан или сделанное отменено — окно закрывается, «Обзор» обновляется */
    function modalDone(type, id) {
      if (!modal || modal.type !== type || modal.id !== Number(id)) return;
      modal.changed = true;
      document.getElementById('an-modal')?.close();
    }

    // Пока что-то раскрыто или идёт действие — фоновое обновление вкладку не перерисовывает
    const canRefresh = () => !st.loading && !st.busy && st.open.size === 0 && !st.jAll && st.colAll.size === 0 && st.msgOpen.size === 0
      && st.check.size === 0 && st.no.size === 0 && !document.getElementById('an-modal')?.open;

    return { load, render, onClick, canRefresh, formSaved, formClosed, openCard, openAction, show };
  }

  window.STAFF_ANALYST = { create };
})();
