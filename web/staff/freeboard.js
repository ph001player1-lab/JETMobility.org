/*
 * «🔎 Что свободно на даты» — подбор как на сайте (решение владельца 30.12): «Кабинет» агента,
 * «Прайс» сотрудников и гостя. Даты → все модели сразу (без «показать ещё»), карточками или списком:
 * фото, цена, залог и календарь каждой машины — выбранные даты и неделя до и после. Ниже — занятые, ближайшие
 * по датам первыми: с какого дня освободится, соседние свободные даты, комбо. Виды техники (можно несколько),
 * комбо и бюджет отбирают уже загруженный список.
 * Список, цены, занятость и комбо считает сервер (/free, freeBoard.js) тем же кодом, что сайт. Что в ответе,
 * решают права: номера машин и чем заняты — сотрудникам, «Забронировать» — тем, кому можно бронировать, личная
 * ссылка в тексте для клиента — агенту. Тексты — i18n (fd.*, pr.fit*).
 */
(function () {
  'use strict';

  const DAY_MS = 86400000;
  const TYPES = ['car', 'scooter', 'motorcycle'];
  const TYPE_ICON = { scooter: '🛵', motorcycle: '🏍', car: '🚗' };
  // Вид «Карточки» или «Список» — помним на этом устройстве
  const VIEW_KEY = 'jr_fd_view';
  // Пока вкладка открыта, список обновляется не чаще раза в минуту
  const FRESH_MS = 60000;
  // «Чуть дороже»: до +20% к бюджету, не больше 3 моделей
  const OVER = 1.2;
  const OVER_MAX = 3;

  const bkkToday = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
  const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
  const isoOk = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
  const dm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
  const dmy = (iso) => `${dm(iso)}.${iso.slice(0, 4)}`;
  const span = (a, b) => (a === b ? dm(a) : `${dm(a)}–${dm(b)}`);

  /**
   * ctx — { api, t, esc, money, seasonName, openBooking? };
   * opts.key — имя блока на экране; opts.params() — добавка к запросу («cab=1&source=…»);
   * opts.canCopy — кнопка «Скопировать для клиента»; opts.toCalc({ model, from, days }) — расчёт по дням;
   * opts.below — { label(), to } — ссылка к тому, что на экране под длинным списком (селектор)
   */
  function create(ctx, opts) {
    const { api, t, esc } = ctx;
    const money = (n) => ctx.money(n);
    const st = {
      from: bkkToday(), to: addDays(bkkToday(), 7), span: 7, types: new Set(), combo: false, budget: 0, mode: 'total',
      view: (() => { try { return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'cards'; } catch { return 'cards'; } })(), data: null, key: '', at: 0, error: null, loading: '', seq: 0
    };
    const sel = `[data-fd-box="${opts.key}"]`;
    const box = () => document.querySelector(sel);

    /* ------------------------------------------------------------ Данные */

    /** Что не так с датами (ключ текста) или null */
    const datesBad = () => {
      if (!isoOk(st.from) || !isoOk(st.to) || st.to <= st.from) return 'pr.badDates';
      if (st.from < bkkToday()) return 'fd.past';
      return daysBetween(st.from, st.to) > 365 ? 'fd.long' : null;
    };
    const keyNow = () => `${st.from}|${st.to}|${opts.params ? opts.params() : ''}`;

    let timer = null;
    function load(delay = 0) {
      clearTimeout(timer);
      const key = keyNow();
      if (datesBad() || st.loading === key || (st.key === key && st.data && Date.now() - st.at < FRESH_MS)) return;
      timer = setTimeout(() => {
        const seq = ++st.seq;
        st.loading = key;
        const extra = opts.params ? opts.params() : '';
        api(`/free?from=${st.from}&to=${st.to}${extra ? `&${extra}` : ''}`)
          .then((r) => { if (seq === st.seq) Object.assign(st, { data: r, key, at: Date.now(), error: null, loading: '' }); })
          .catch(() => { if (seq === st.seq) Object.assign(st, { error: key, loading: '' }); })
          .finally(() => { if (seq === st.seq) paint(); });
      }, delay);
    }

    /** Поменяли даты: старый список прячем, новый загружаем */
    function reload(delay = 0) {
      if (!datesBad()) st.span = daysBetween(st.from, st.to);
      st.error = null;
      paint();
      load(delay);
    }

    /** Даты из кнопки («свободна 05.01–12.01»): в поля и заново; список новый — показываем с начала */
    function setDates(from, to) {
      Object.assign(st, { from, to });
      const el = box();
      const [a, b] = [el.querySelector('[data-fd-from]'), el.querySelector('[data-fd-to]')];
      a.value = from;
      b.min = addDays(from, 1);
      b.value = to;
      reload();
      el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }

    /* ------------------------------------------------------------- Экран */

    function html() {
      // Портал открыт со вчерашнего дня: день выдачи уже прошёл — сдвигаем срок на сегодня
      if (isoOk(st.from) && isoOk(st.to) && st.from < bkkToday()) {
        st.from = bkkToday();
        st.to = addDays(st.from, st.span);
      }
      load();
      const modes = ['total', 'day'].map((m) => `<button type="button" class="chip" data-fd-mode="${m}" aria-pressed="${st.mode === m}">${esc(t(m === 'day' ? 'pr.fitDay' : 'pr.fitTotal'))}</button>`).join('');
      return `<section class="card fd" data-fd-box="${esc(opts.key)}" aria-labelledby="fd-${esc(opts.key)}">
        <h3 id="fd-${esc(opts.key)}">🔎 ${esc(t('fd.title'))}</h3>
        <div class="fd-form">
          <label class="field"><span>${esc(t('pr.calcFrom'))}</span><input class="search" type="date" data-fd-from min="${bkkToday()}" value="${esc(st.from)}"></label>
          <label class="field"><span>${esc(t('pr.calcTo'))}</span><input class="search" type="date" data-fd-to min="${isoOk(st.from) ? addDays(st.from, 1) : bkkToday()}" value="${esc(st.to)}"></label>
          <label class="field fd-form__budget"><span>${esc(t('fd.budget'))}</span><input class="search" inputmode="numeric" data-fd-budget value="${st.budget ? esc(String(st.budget)) : ''}" placeholder="${esc(t('pr.fitHint'))}" autocomplete="off"></label>
          <div class="chips fd-form__modes" role="group" aria-label="${esc(t('fd.budget'))}" data-fd-modes${st.budget ? '' : ' hidden'}>${modes}</div>
        </div>
        <div class="fd-out" data-fd-out aria-live="polite">${out()}</div>
      </section>`;
    }

    const valueOf = (m) => (st.mode === 'day' ? m.perDay : m.total) || 0;
    const byPrice = (x, y) => (x.total || Infinity) - (y.total || Infinity) || x.model.localeCompare(y.model);
    // Под бюджет — ближе к нему выше; без бюджета — от дешёвых к дорогим, без цены в конце
    const order = (x, y) => (st.budget ? valueOf(y) - valueOf(x) || x.model.localeCompare(y.model) : byPrice(x, y));

    /** Что показать: свободные и занятые выбранных видов под бюджет, «чуть дороже» и счётчики на кнопках */
    function pick() {
      const list = st.data?.models || [];
      const under = (v) => !st.budget || (v > 0 && v <= st.budget);
      const fits = (m) => under(valueOf(m));
      const comboValue = (c) => (st.mode === 'day' ? Math.round((c.total || 0) / st.data.days) : c.total) || 0;
      const typed = (m) => !st.types.size || st.types.has(m.type);
      const free = list.filter((m) => m.free > 0);
      const away = (m) => (m.near ? Math.abs(m.near.shift) : 99);
      const busy = list.filter((m) => !m.free && typed(m) && (fits(m) || (m.combo && under(comboValue(m.combo)))))
        .sort((x, y) => away(x) - away(y) || (x.freeFrom || '9999').localeCompare(y.freeFrom || '9999') || x.model.localeCompare(y.model));
      return {
        types: TYPES.filter((ty) => list.some((m) => m.type === ty)),
        count: (ty) => free.filter((m) => fits(m) && (ty === 'all' || m.type === ty)).length,
        combos: busy.filter((m) => m.combo).length,
        free: st.combo ? [] : free.filter((m) => typed(m) && fits(m)).sort(order),
        over: st.budget && !st.combo ? free.filter((m) => typed(m) && valueOf(m) > st.budget && valueOf(m) <= st.budget * OVER).sort((x, y) => valueOf(x) - valueOf(y)).slice(0, OVER_MAX) : [],
        busy: st.combo ? busy.filter((m) => m.combo) : busy
      };
    }

    function out() {
      const bad = datesBad();
      if (bad) return `<p class="md-status is-error">${esc(t(bad))}</p>`;
      const key = keyNow();
      if (st.error === key) return `<p class="md-status is-error">${esc(t('fd.failed'))} <button type="button" class="link" data-fd-retry>${esc(t('fd.retry'))}</button></p>`;
      if (!st.data || st.key !== key) return `<p class="muted">${esc(t('fd.loading'))}</p>`;
      const p = pick();
      const chip = (attr, on, label, n) => `<button type="button" class="chip" ${attr} aria-pressed="${on}">${label} <b>${n}</b></button>`;
      const chips = [
        chip('data-fd-type="all"', !st.types.size && !st.combo, esc(t('pr.all')), p.count('all')),
        ...p.types.map((ty) => chip(`data-fd-type="${ty}"`, st.types.has(ty), `${TYPE_ICON[ty]} ${esc(t(`fd.type.${ty}`))}`, p.count(ty))),
        p.combos || st.combo ? chip('data-fd-combos', st.combo, `🔀 ${esc(t('fd.combo'))}`, p.combos) : ''
      ].join('');
      const views = [['cards', '▦'], ['list', '☰']].map(([v, icon]) => `<button type="button" class="chip" data-fd-view="${v}" aria-pressed="${st.view === v}" title="${esc(t(`fd.view.${v}`))}" aria-label="${esc(t(`fd.view.${v}`))}"><span aria-hidden="true">${icon}</span><span class="fd-view__t"> ${esc(t(`fd.view.${v}`))}</span></button>`).join('');
      const none = st.budget ? t(p.busy.length ? 'pr.fitNoneFree' : 'pr.fitNone') : t('fd.none');
      const kinds = new Set(st.data.models.flatMap((m) => m.units.flatMap((u) => u.spans.map(([k]) => k))));
      const legend = ['free', ...['busy', 'rent', 'reserve', 'service'].filter((k) => kinds.has(k))]
        .map((k) => `<span><i class="fd-key fd-key--${k}"></i>${esc(t(`fd.k.${k}`))}</span>`).join('');
      return `
        <div class="fd-bar"><div class="chips" role="group" aria-label="${esc(t('fd.types'))}">${chips}</div>
          <div class="chips fd-views" role="group" aria-label="${esc(t('fd.view'))}">${views}</div></div>
        <div class="fd-info muted"><span>${esc(t('pr.calcPay', { days: st.data.days }))}</span>${legend}
          ${opts.below ? `<button type="button" class="link" data-fd-below>${esc(opts.below.label())} ↓</button>` : ''}</div>
        ${seasonsHtml()}
        ${p.free.length ? group(p.free) : st.combo ? '' : `<p class="muted">${esc(none)}</p>`}
        ${p.over.length ? `<p class="fd-sub">${esc(t('pr.fitOver'))}</p>${group(p.over)}` : ''}
        ${p.busy.length ? `<p class="fd-sub">${esc(t(st.combo ? 'fd.comboHead' : 'fd.busyHead', { n: p.busy.length }))}</p>${group(p.busy)}` : ''}`;
    }

    /** Модели одного раздела: карточками или строками с общей шкалой дат, которая не уезжает при прокрутке */
    const group = (list) => (st.view === 'list'
      ? `<div class="fd-rows"><div class="fd-row fd-rows__ax"><div class="fd-row__cal">${axis(list.some((m) => m.units.some((u) => u.plate)))}</div></div>${list.map(row).join('')}</div>`
      : `<div class="fd-list">${list.map(card).join('')}</div>`);

    /* ----------------------------------------------------------- Сезоны */

    const dot = (color) => `<i class="fd-dot" style="background:${esc(color)}"></i>`;
    const mixed = () => (st.data.seasons || []).length > 1;
    /** Даты в разных сезонах: какие дни в каком — один раз над списком */
    const seasonsHtml = () => (mixed() ? `<p class="fd-seasons"><span>${esc(t('fd.seasons'))}</span>${st.data.seasons
      .map((s) => `<span class="fd-seasons__i">${dot(s.color)}<b>${esc(ctx.seasonName(s.name))}</b> ${esc(span(s.from, s.to))}</span>`).join('')}</p>` : '');
    /** Цена модели по сезонам, как в калькуляторе сайта: полоса по числу дней и строка на сезон */
    function partsHtml(m) {
      if (!m.parts) return '';
      const rows = m.parts.map((p) => `<li>${dot(p.color)}<span>${esc(span(p.from, p.to))} <small>${esc(ctx.seasonName(p.season))}</small></span><span>${p.days} × ${esc(money(p.price))}</span><b>${esc(money(p.sum))}</b></li>`).join('');
      return `<div class="fd-parts"><div class="fd-parts__bar" aria-hidden="true">${m.parts.map((p) => `<i style="flex:${p.days};background:${esc(p.color)}"></i>`).join('')}</div><ul>${rows}</ul></div>`;
    }
    /** То же в строке списка — коротко: «● 4 × 980 ฿ ● 4 × 700 ฿» */
    const partsLine = (m) => (m.parts ? `<span class="fd-partsline">${m.parts.map((p) => `<span title="${esc(`${span(p.from, p.to)} · ${ctx.seasonName(p.season)}`)}">${dot(p.color)}${p.days} × ${esc(money(p.price))}</span>`).join('')}</span>` : '');

    /* --------------------------------------------------------- Календарь */

    const win = () => {
      const { from, to } = st.data.window;
      return { from, n: daysBetween(from, to) + 1, a: daysBetween(from, st.data.from), b: daysBetween(from, st.data.to) };
    };
    const at = (w, a, b) => `left:${((a / w.n) * 100).toFixed(2)}%;width:${(((b - a + 1) / w.n) * 100).toFixed(2)}%`;

    /** Шкала: выбранные даты над своей полосой, края — если помещаются; числа дней — когда широко (staff.css) */
    function axis(plates) {
      const w = win();
      const share = (w.b - w.a + 1) / w.n;
      const end = addDays(w.from, w.n - 1);
      const mark = (pos, text, main) => `<span class="${main ? 'is-main' : ''}" style="${pos}">${esc(text)}</span>`;
      const left = (i) => `left:${((i / w.n) * 100).toFixed(2)}%`;
      const right = (i) => `right:${(((w.n - 1 - i) / w.n) * 100).toFixed(2)}%`;
      const size = w.n <= 24 ? 's' : w.n <= 45 ? 'm' : '';
      const days = size ? `<div class="fd-ax__days fd-ax__days--${size}">${Array.from({ length: w.n }, (_, i) => `<i class="${i >= w.a && i <= w.b ? 'is-in' : ''}">${Number(addDays(w.from, i).slice(8))}</i>`).join('')}</div>` : '';
      return `<div class="fd-ax${plates ? ' fd-ax--plates' : ''}" aria-hidden="true"><div class="fd-ax__marks">
        ${w.a / w.n >= 0.18 ? mark('left:0', dm(w.from)) : ''}
        ${share >= 0.36 ? mark(left(w.a), dm(st.data.from), true) + mark(right(w.b), dm(st.data.to), true) : mark(left(w.a), span(st.data.from, st.data.to), true)}
        ${(w.n - 1 - w.b) / w.n >= 0.18 ? mark('right:0', dm(end)) : ''}</div>${days}${mixed() ? `<div class="fd-ax__seasons">${st.data.seasons
          .map((s) => `<i style="${at(w, daysBetween(w.from, s.from), daysBetween(w.from, s.to))};background:${esc(s.color)}"></i>`).join('')}</div>` : ''}</div>`;
    }

    /** Без номеров (агент, гость) строки одинаковых машин ничем не отличаются — одна строка «✓ × 4» */
    function sameTogether(units) {
      const out = [];
      for (const u of units) {
        const same = !u.plate && out.find((x) => x.free === u.free && !x.plate && JSON.stringify(x.spans) === JSON.stringify(u.spans));
        if (same) same.n += 1; else out.push({ ...u, n: 1 });
      }
      return out;
    }

    /** Календарь модели: строка на машину. Свободная строка у сотрудника — кнопка брони именно этой машины */
    function calendar(m, withAxis) {
      const w = win();
      const day = (i) => addDays(w.from, i);
      // Занятость уходит за край календаря — пишем только видимый конец
      const when = (a, b) => (a === 0 && b === w.n - 1 ? '' : a === 0 ? t('fd.until', { date: dm(day(b)) }) : b === w.n - 1 ? t('fd.since', { date: dm(day(a)) }) : span(day(a), day(b)));
      const units = sameTogether(m.units).map((u) => {
        const words = u.spans.map(([k, a, b]) => `${t(`fd.k.${k}`)} ${when(a, b)}`.trim()).join(', ');
        const title = [u.plate, u.free ? `${t('fd.k.free')}${u.n > 1 ? ` × ${u.n}` : ''}` : '', words].filter(Boolean).join(' · ');
        const bars = u.spans.map(([k, a, b]) => {
          const text = when(a, b);
          return `<i class="fd-b fd-b--${k}" style="${at(w, a, b)}">${(b - a + 1) / w.n >= (text.length > 9 ? 0.3 : 0.22) ? esc(text) : ''}</i>`;
        }).join('');
        const track = `${u.plate ? `<span class="fd-u__n">${esc(u.plate)}</span>` : ''}<span class="fd-track"><i class="fd-band" style="${at(w, w.a, w.b)}">${u.free ? `✓${u.n > 1 ? ` × ${u.n}` : ''}` : ''}</i>${bars}</span>`;
        return u.free && u.id && m.vehicleId && ctx.openBooking
          ? `<button type="button" class="fd-u is-free" data-fd-book="${u.id}" title="${esc(`${t('fd.book')}: ${title}`)}" aria-label="${esc(`${t('fd.book')}: ${title}`)}">${track}</button>`
          : `<div class="fd-u${u.free ? ' is-free' : ''}" role="img" title="${esc(title)}" aria-label="${esc(title)}">${track}</div>`;
      }).join('');
      return `<div class="fd-cal">${withAxis ? axis(m.units.some((u) => u.plate)) : ''}${units}</div>`;
    }

    /** Комбо занятой модели: её дни и замена на остальные — сразу с ценой и бронью */
    function comboHtml(m) {
      const c = m.combo;
      if (!c) return '';
      const segs = c.segments.map((s) => `<li><b>${esc(span(s.from, s.to))}</b><span>${esc(s.model)}${s.plate ? ` <small>${esc(s.plate)}</small>` : ''}</span><span class="fd-combo__s">${s.total ? esc(money(s.total)) : ''}</span></li>`).join('');
      const sum = [c.total ? money(c.total) : t('fd.ask'), c.deposit ? t('pr.calcDep', { sum: money(c.deposit) }) : ''].filter(Boolean).join(' · ');
      const book = Boolean(ctx.openBooking && c.segments.every((s) => s.vehicleId));
      return `<div class="fd-combo"><p class="fd-combo__head">🔀 ${esc(c.sameModel ? t('fd.comboSame') : t('fd.comboDays', { n: c.wantedDays, days: st.data.days }))}</p>
        <ul>${segs}</ul><p class="fd-combo__sum">${esc(sum)}</p>
        ${book || opts.canCopy ? `<div class="fd-card__btns">
          ${book ? `<button type="button" class="btn btn--small btn--primary" data-fd-combo="${esc(m.model)}">${esc(t('fd.comboBook'))}</button>` : ''}
          ${opts.canCopy ? copyBtn(m, true) : ''}</div>` : ''}</div>`;
    }

    /** Цена модели: крупно — за срок (или в сутки, если так считают бюджет), мелко — второе и залог */
    function priceHtml(m) {
      const dep = m.deposit ? t('pr.calcDep', { sum: money(m.deposit) }) : '';
      const line = (big, small) => `<div class="fd-card__price"><b>${esc(big)}</b>${[small, dep].filter(Boolean).map((x) => `<span>${esc(x)}</span>`).join('')}</div>`;
      if (!m.total) return line(m.fromPerDay ? t('fd.fromPrice', { sum: money(m.fromPerDay) }) : t('fd.ask'), '');
      return st.mode === 'day' && st.budget
        ? line(`${money(m.perDay)} ${t('pr.fitPerDay')}`, t('pr.fitSum', { sum: money(m.total), days: st.data.days }))
        : line(money(m.total), t('pr.calcAvg', { sum: money(m.perDay) }));
    }

    const copyBtn = (m, combo = false, icon = false) => `<button type="button" class="btn btn--small${icon ? ' fd-icon' : ''}" data-fd-copy="${esc(m.model)}"${combo ? ' data-fd-copy-combo' : ''} title="${esc(t('fd.copy'))}" aria-label="${esc(t('fd.copy'))}">📋${icon ? '' : ` ${esc(t(combo ? 'fd.copyShort' : 'fd.copy'))}`}</button>`;
    /** Кнопки свободной модели; icon — в строке списка: у «скопировать» только значок */
    const buttons = (m, icon) => [
      m.vehicleId && ctx.openBooking ? `<button type="button" class="btn btn--small btn--primary" data-fd-book="${m.vehicleId}">${esc(t('fd.book'))}</button>` : '',
      opts.canCopy && m.free ? copyBtn(m, false, icon) : '',
      opts.toCalc && m.total && m.free ? `<button type="button" class="btn btn--small fd-icon" data-fd-calc="${esc(m.model)}" title="${esc(t('fd.calc'))}" aria-label="${esc(t('fd.calc'))}">🧮</button>` : ''
    ].filter(Boolean).join('');
    /** Свободно N из M; у занятой — с какого дня освободится */
    const stateHtml = (m) => (m.free ? `<span class="fd-free">${esc(t('pr.fitFree', { n: m.free, of: m.count }))}</span>`
      : `<span class="fd-taken">${esc(m.freeFrom ? t('fd.freeFrom', { date: dm(m.freeFrom) }) : t('fd.freeLater'))}</span>`);
    /** Занятая модель: ближайшие даты того же срока, когда она свободна, — одной кнопкой */
    const nearBtn = (m) => (m.near ? `<button type="button" class="chip fd-near" data-fd-near="${m.near.from}|${m.near.to}">📅 ${esc(t('fd.near', { dates: span(m.near.from, m.near.to) }))}</button>` : '');

    function card(m) {
      const photo = m.photo ? `<img src="${esc(m.photo)}" alt="" loading="lazy" width="120" height="80">` : `<span aria-hidden="true">${TYPE_ICON[m.type] || '•'}</span>`;
      const btns = buttons(m, false);
      return `<article class="fd-card${m.free ? '' : ' is-busy'}">
        <div class="fd-card__top">
          <div class="fd-card__photo">${photo}</div>
          <div class="fd-card__main"><h4>${esc(m.model)}</h4>${priceHtml(m)}${stateHtml(m)}</div>
        </div>
        ${partsHtml(m)}
        ${nearBtn(m)}
        ${calendar(m, true)}
        ${comboHtml(m)}
        ${btns ? `<div class="fd-card__btns">${btns}</div>` : ''}
      </article>`;
    }

    const row = (m) => `<article class="fd-row${m.free ? '' : ' is-busy'}">
        <div class="fd-row__main"><h4>${TYPE_ICON[m.type] || '•'} ${esc(m.model)}</h4>${priceHtml(m)}${partsLine(m)}${stateHtml(m)}${nearBtn(m)}</div>
        <div class="fd-row__cal">${calendar(m, false)}${comboHtml(m)}</div>
        <div class="fd-row__btns">${buttons(m, true)}</div>
      </article>`;

    function paint() {
      const el = box()?.querySelector('[data-fd-out]');
      if (el) {
        // Список рисуется заново — кнопка, на которой стояли с клавиатуры, остаётся выбранной
        const was = el.contains(document.activeElement) ? [...document.activeElement.attributes].find((x) => x.name.startsWith('data-fd-')) : null;
        el.innerHTML = out();
        if (was) [...el.querySelectorAll(`[${was.name}]`)].find((x) => x.getAttribute(was.name) === was.value)?.focus({ preventScroll: true });
      }
      const modes = box()?.querySelector('[data-fd-modes]');
      if (modes) {
        modes.hidden = !st.budget;
        modes.querySelectorAll('[data-fd-mode]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.fdMode === st.mode)));
      }
    }

    /* ----------------------------------------------------- Текст клиенту */

    /** Модель, даты, цена и залог на языке портала; у агента — его ссылка: заявка по ней засчитается ему */
    function clientText(m, combo) {
      const c = combo ? m.combo : null;
      return [
        c && !c.sameModel ? `${m.model} · ${t('fd.combo')}` : m.model,
        `${(st.data.from.slice(0, 4) === st.data.to.slice(0, 4) ? dm : dmy)(st.data.from)} – ${dmy(st.data.to)} (${t('fd.txt.days', { n: st.data.days })})`,
        ...(c ? [...c.segments.map((s) => `${span(s.from, s.to)}: ${s.model}${s.total ? ` — ${money(s.total)}` : ''}`), t('fd.txt.swap')] : []),
        ...(c ? [c.total ? t('fd.txt.rent', { sum: money(c.total), day: money(Math.round(c.total / st.data.days)) }) : t('fd.txt.ask')]
          : [m.total ? t('fd.txt.rent', { sum: money(m.total), day: money(m.perDay) }) : t('fd.txt.ask'),
            // Даты в разных сезонах — откуда сумма, видно и клиенту
            ...(m.parts || []).map((p) => `  ${span(p.from, p.to)}: ${p.days} × ${money(p.price)} = ${money(p.sum)}`)]),
        (c || m).deposit ? t('fd.txt.deposit', { sum: money((c || m).deposit) }) : '',
        st.data.link ? t('fd.txt.link', { link: st.data.link }) : ''
      ].filter(Boolean).join('\n');
    }

    async function copy(m, button, combo) {
      const value = clientText(m, combo);
      try {
        await navigator.clipboard.writeText(value);
      } catch {
        // Браузер не дал доступ к буферу — старый способ: через невидимое поле
        const area = document.createElement('textarea');
        area.value = value;
        area.className = 'fd-copyarea';
        document.body.append(area);
        area.select();
        document.execCommand?.('copy');
        area.remove();
      }
      const label = button.textContent;
      button.textContent = button.classList.contains('fd-icon') ? '✓' : t('cab.copied');
      setTimeout(() => { if (button.isConnected) button.textContent = label; }, 1500);
    }

    /* ------------------------------------------------------------ События */

    const inside = (event) => Boolean(event.target.closest?.(sel));
    const modelOf = (name) => (st.data?.models || []).find((m) => m.model === name) || null;

    function onClick(event) {
      if (!inside(event)) return false;
      const el = event.target.closest('button');
      if (!el) return false;
      const d = el.dataset;
      if (d.fdType) {
        // Виды нажимаются по отдельности, сколько угодно сразу; «Все» отжимает остальные
        if (d.fdType === 'all') { st.types.clear(); st.combo = false; } else if (!st.types.delete(d.fdType)) st.types.add(d.fdType);
        paint();
        return true;
      }
      if ('fdCombos' in d) { st.combo = !st.combo; paint(); return true; }
      if (d.fdView) {
        st.view = d.fdView === 'list' ? 'list' : 'cards';
        try { localStorage.setItem(VIEW_KEY, st.view); } catch { /* хранилище недоступно — вид только до закрытия */ }
        paint();
        return true;
      }
      if ('fdBelow' in d) { document.querySelector(opts.below.to)?.scrollIntoView({ block: 'start', behavior: 'smooth' }); return true; }
      if (d.fdNear) { setDates(...d.fdNear.split('|')); return true; }
      if (d.fdMode) { st.mode = d.fdMode === 'day' ? 'day' : 'total'; paint(); return true; }
      if ('fdRetry' in d) { reload(); return true; }
      if (d.fdBook) { ctx.openBooking({ vehicleId: Number(d.fdBook), bookFrom: st.data.from, bookTo: st.data.to }); return true; }
      if (d.fdCombo) {
        const combo = modelOf(d.fdCombo)?.combo?.segments;
        if (combo) ctx.openBooking({ vehicleId: combo[0].vehicleId, bookFrom: st.data.from, bookTo: st.data.to, combo });
        return true;
      }
      if (d.fdCopy) { const m = modelOf(d.fdCopy); if (m) copy(m, el, 'fdCopyCombo' in d); return true; }
      if (d.fdCalc) { opts.toCalc({ model: d.fdCalc, from: st.data.from, days: daysBetween(st.data.from, st.data.to) }); return true; }
      return false;
    }

    function onInput(event) {
      if (!inside(event) || !event.target.matches('[data-fd-budget]')) return false;
      st.budget = Number(event.target.value.replace(/[^\d]/g, '').slice(0, 9)) || 0;
      paint();
      return true;
    }

    function onChange(event) {
      if (!inside(event)) return false;
      const el = event.target;
      if (el.matches('[data-fd-budget]')) { el.value = st.budget ? String(st.budget) : ''; return true; }
      const toEl = box().querySelector('[data-fd-to]');
      if (el.matches('[data-fd-from]')) {
        st.from = el.value;
        // День возврата раньше новой выдачи — сдвигаем его, срок остаётся тем же (последний верный)
        if (isoOk(st.from)) {
          if (!isoOk(st.to) || st.to <= st.from) st.to = addDays(st.from, st.span);
          toEl.min = addDays(st.from, 1);
          toEl.value = st.to;
        }
        reload(150);
        return true;
      }
      if (el.matches('[data-fd-to]')) { st.to = el.value; reload(150); return true; }
      return false;
    }

    return { html, onClick, onInput, onChange };
  }

  window.STAFF_FREE = { create };
})();
