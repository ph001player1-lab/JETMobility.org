/*
 * «🔎 Что свободно на даты» — подбор как на сайте (решение владельца 30.12): «Кабинет» агента,
 * «Прайс» сотрудников и гостя. Даты → все модели с фото, ценой и залогом; тип и бюджет отбирают уже
 * загруженный список, занятые — отдельно внизу, с какого дня освободятся.
 * Список и цены считает сервер (/free, freeBoard.js) тем же кодом, что сайт. Что в ответе, решают права:
 * номера свободных машин — сотрудникам, «Забронировать» — тем, кому можно бронировать, личная ссылка
 * в тексте для клиента — агенту. Тексты — i18n (fd.*, pr.fit*).
 */
(function () {
  'use strict';

  const DAY_MS = 86400000;
  const TYPES = ['car', 'scooter', 'motorcycle'];
  const TYPE_ICON = { scooter: '🛵', motorcycle: '🏍', car: '🚗' };
  // Сколько карточек видно сразу: в «Кабинете» под блоком ещё заявки
  const FIRST = 6;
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

  /**
   * ctx — { api, t, esc, money, openBooking? };
   * opts.key — имя блока на экране; opts.params() — добавка к запросу («cab=1&source=…»);
   * opts.canCopy — кнопка «Скопировать для клиента»; opts.toCalc({ model, from, days }) — расчёт по дням
   */
  function create(ctx, opts) {
    const { api, t, esc } = ctx;
    const money = (n) => ctx.money(n);
    const st = {
      from: bkkToday(), to: addDays(bkkToday(), 7), span: 7, type: 'all', budget: 0, mode: 'total',
      all: false, busy: false, data: null, key: '', at: 0, error: null, loading: '', seq: 0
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
      st.all = false;
      paint();
      load(delay);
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

    /** Что показать: свободные и занятые выбранного типа под бюджет, «чуть дороже» и счётчики на кнопках */
    function pick() {
      const list = st.data?.models || [];
      const fits = (m) => !st.budget || (valueOf(m) > 0 && valueOf(m) <= st.budget);
      const typed = (m) => st.type === 'all' || m.type === st.type;
      const free = list.filter((m) => m.free > 0);
      return {
        types: TYPES.filter((ty) => list.some((m) => m.type === ty)),
        count: (ty) => free.filter((m) => fits(m) && (ty === 'all' || m.type === ty)).length,
        free: free.filter((m) => typed(m) && fits(m)).sort(order),
        over: st.budget ? free.filter((m) => typed(m) && valueOf(m) > st.budget && valueOf(m) <= st.budget * OVER).sort((x, y) => valueOf(x) - valueOf(y)).slice(0, OVER_MAX) : [],
        busy: list.filter((m) => !m.free && typed(m) && fits(m)).sort((x, y) => (x.freeFrom || '9999').localeCompare(y.freeFrom || '9999') || x.model.localeCompare(y.model))
      };
    }

    function out() {
      const bad = datesBad();
      if (bad) return `<p class="md-status is-error">${esc(t(bad))}</p>`;
      const key = keyNow();
      if (st.error === key) return `<p class="md-status is-error">${esc(t('fd.failed'))} <button type="button" class="link" data-fd-retry>${esc(t('fd.retry'))}</button></p>`;
      if (!st.data || st.key !== key) return `<p class="muted">${esc(t('fd.loading'))}</p>`;
      const p = pick();
      const chips = ['all', ...p.types].map((ty) => `<button type="button" class="chip" data-fd-type="${ty}" aria-pressed="${st.type === ty}">${ty === 'all' ? esc(t('pr.all')) : `${TYPE_ICON[ty]} ${esc(t(`fd.type.${ty}`))}`} <b>${p.count(ty)}</b></button>`).join('');
      const shown = st.all ? p.free : p.free.slice(0, FIRST);
      const rest = p.free.length - shown.length;
      const none = st.budget ? t(p.busy.length ? 'pr.fitNoneFree' : 'pr.fitNone') : t('fd.none');
      return `
        <div class="fd-bar"><div class="chips" role="group" aria-label="${esc(t('fd.types'))}">${chips}</div>
          <span class="muted fd-bar__days">${esc(t('pr.calcPay', { days: st.data.days }))}</span></div>
        ${shown.length ? `<div class="fd-list">${shown.map(card).join('')}</div>` : `<p class="muted">${esc(none)}</p>`}
        ${rest > 0 ? `<button type="button" class="btn fd-more" data-fd-more>${esc(t('fd.more', { n: rest }))}</button>` : ''}
        ${p.over.length ? `<p class="fd-sub">${esc(t('pr.fitOver'))}</p><div class="fd-list">${p.over.map(card).join('')}</div>` : ''}
        ${p.busy.length ? `<button type="button" class="btn btn--small fd-busybtn" data-fd-busy aria-expanded="${st.busy}">${esc(t('fd.busy', { n: p.busy.length }))} <span aria-hidden="true">${st.busy ? '▴' : '▾'}</span></button>` : ''}
        ${p.busy.length && st.busy ? `<ul class="fd-busy">${p.busy.map(busyRow).join('')}</ul>` : ''}`;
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

    function card(m) {
      const book = Boolean(m.vehicleId && ctx.openBooking);
      const photo = m.photo ? `<img src="${esc(m.photo)}" alt="" loading="lazy" width="120" height="80">` : `<span aria-hidden="true">${TYPE_ICON[m.type] || '•'}</span>`;
      // Номера свободных машин (только сотрудникам): нажали номер — бронь именно на эту
      const plates = m.plates?.length ? `<div class="fd-card__plates">${m.plates.map((x) => (book
        ? `<button type="button" class="car__plate fd-plate" data-fd-book="${x.id}" title="${esc(t('fd.book'))}">${esc(x.plate)}</button>`
        : `<span class="car__plate">${esc(x.plate)}</span>`)).join('')}</div>` : '';
      const btns = [
        book ? `<button type="button" class="btn btn--small btn--primary" data-fd-book="${m.vehicleId}">${esc(t('fd.book'))}</button>` : '',
        opts.canCopy ? `<button type="button" class="btn btn--small" data-fd-copy="${esc(m.model)}">📋 ${esc(t('fd.copy'))}</button>` : '',
        opts.toCalc && m.total ? `<button type="button" class="btn btn--small" data-fd-calc="${esc(m.model)}" title="${esc(t('fd.calc'))}" aria-label="${esc(t('fd.calc'))}">🧮</button>` : ''
      ].filter(Boolean).join('');
      return `<article class="fd-card">
        <div class="fd-card__top">
          <div class="fd-card__photo">${photo}</div>
          <div class="fd-card__main">
            <h4>${esc(m.model)}</h4>
            ${priceHtml(m)}
            <span class="fd-card__free">${esc(t('pr.fitFree', { n: m.free, of: m.count }))}</span>
          </div>
        </div>
        ${plates}
        ${btns ? `<div class="fd-card__btns">${btns}</div>` : ''}
      </article>`;
    }

    const busyRow = (m) => `<li><span class="fd-busy__name">${TYPE_ICON[m.type] || '•'} ${esc(m.model)}</span>
      <span class="fd-busy__when">${esc(m.freeFrom ? t('fd.freeFrom', { date: dm(m.freeFrom) }) : t('fd.freeLater'))}</span>
      <span class="fd-busy__sum">${m.total ? esc(st.mode === 'day' && st.budget ? `${money(m.perDay)} ${t('pr.fitPerDay')}` : money(m.total)) : ''}</span></li>`;

    function paint() {
      const el = box()?.querySelector('[data-fd-out]');
      if (el) el.innerHTML = out();
      const modes = box()?.querySelector('[data-fd-modes]');
      if (modes) {
        modes.hidden = !st.budget;
        modes.querySelectorAll('[data-fd-mode]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.fdMode === st.mode)));
      }
    }

    /* ----------------------------------------------------- Текст клиенту */

    /** Модель, даты, цена и залог на языке портала; у агента — его ссылка: заявка по ней засчитается ему */
    function clientText(m) {
      return [
        m.model,
        `${(st.data.from.slice(0, 4) === st.data.to.slice(0, 4) ? dm : dmy)(st.data.from)} – ${dmy(st.data.to)} (${t('fd.txt.days', { n: st.data.days })})`,
        m.total ? t('fd.txt.rent', { sum: money(m.total), day: money(m.perDay) }) : t('fd.txt.ask'),
        m.deposit ? t('fd.txt.deposit', { sum: money(m.deposit) }) : '',
        st.data.link ? t('fd.txt.link', { link: st.data.link }) : ''
      ].filter(Boolean).join('\n');
    }

    async function copy(m, button) {
      const value = clientText(m);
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
      button.textContent = t('cab.copied');
      setTimeout(() => { if (button.isConnected) button.textContent = `📋 ${t('fd.copy')}`; }, 1500);
    }

    /* ------------------------------------------------------------ События */

    const inside = (event) => Boolean(event.target.closest?.(sel));
    const modelOf = (name) => (st.data?.models || []).find((m) => m.model === name) || null;

    function onClick(event) {
      if (!inside(event)) return false;
      const el = event.target.closest('button');
      if (!el) return false;
      const d = el.dataset;
      if (d.fdType) { st.type = d.fdType; st.all = false; paint(); return true; }
      if (d.fdMode) { st.mode = d.fdMode === 'day' ? 'day' : 'total'; paint(); return true; }
      if ('fdMore' in d) { st.all = true; paint(); return true; }
      if ('fdBusy' in d) { st.busy = !st.busy; paint(); return true; }
      if ('fdRetry' in d) { reload(); return true; }
      if (d.fdBook) { ctx.openBooking({ vehicleId: Number(d.fdBook), bookFrom: st.data.from, bookTo: st.data.to }); return true; }
      if (d.fdCopy) { const m = modelOf(d.fdCopy); if (m) copy(m, el); return true; }
      if (d.fdCalc) { opts.toCalc({ model: d.fdCalc, from: st.data.from, days: daysBetween(st.data.from, st.data.to) }); return true; }
      return false;
    }

    function onInput(event) {
      if (!inside(event) || !event.target.matches('[data-fd-budget]')) return false;
      st.budget = Number(event.target.value.replace(/[^\d]/g, '').slice(0, 9)) || 0;
      st.all = false;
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
