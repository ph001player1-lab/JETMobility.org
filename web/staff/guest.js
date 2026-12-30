/*
 * Роль «Гость»: человек со стороны, только посмотреть. Простая карточка техники для «Парка» и «Прайс»
 * с калькулятором и таблицей цен — то же, что на сайте. Что гостю можно видеть и что в ответах
 * (без клиентов, денег и ремонтов), решает сервер — server/src/guestView.js. Тексты — i18n (gs.*, cab.*).
 */
(function () {
  'use strict';

  // Разделы гостя; новый раздел портала сюда сам не попадает
  const TABS = ['game', 'fleet', 'calendar', 'price'];
  const TYPES = ['scooter', 'motorcycle', 'car'];
  const TYPE_ICON = { scooter: '🛵', motorcycle: '🏍', car: '🚗' };

  /** ctx — { api, t, esc, money, locale, seasonName, typeName, shortDate, rerender } */
  function create(ctx) {
    const { api, t, esc, money } = ctx;
    const st = { data: null, failed: false, season: null };
    const calc = window.STAFF_CALC.create(ctx, { key: 'guest', models: () => (st.data?.models || []).map((m) => m.model) });
    // Гость только смотрит: без номеров, брони и текста клиенту
    const free = window.STAFF_FREE.create(ctx, { key: 'guest', toCalc: (x) => calc.show(x) });

    /* ------------------------------------------------------------ «Парк» */

    /** «Свободна сейчас» · «Свободна до 26 дек» · «Занята до 28 дек» · «Занята» (когда освободится — неизвестно) */
    const dayOf = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);   // дата по Пхукету
    const nextBusy = (car) => {
      const next = (car.segments || []).map((s) => Date.parse(s.from)).filter((from) => from > Date.now()).sort((x, y) => x - y)[0];
      return next ? dayOf(next) : null;
    };
    const when = (car) => (car.status === 'free' ? (nextBusy(car) ? t('gs.freeUntil', { date: ctx.shortDate(nextBusy(car)) }) : t('free.now')) : car.until ? t('gs.busyUntil', { date: ctx.shortDate(car.until) }) : t('status.busy'));

    function renderCar(car, tariff) {
      const today = tariff?.tiers?.[0];
      return `
        <article class="card car gs-car">
          ${car.photo ? `<img class="gs-car__photo" src="${esc(car.photo)}" alt="" loading="lazy">` : `<div class="gs-car__photo gs-car__photo--none" aria-hidden="true">${TYPE_ICON[car.type] || '🚗'}</div>`}
          <div class="gs-car__main">
            <div class="car__title">${esc(car.model || '—')}</div>
            <div><span class="car__plate">${esc(car.plate)}</span><span class="muted jr-small">${esc([ctx.typeName(car.type), car.year].filter(Boolean).join(' · '))}</span></div>
            <div><span class="pill pill--${car.status}"><span class="dot dot--${car.status}"></span>${esc(when(car))}</span></div>
            <div class="gs-car__foot">${today ? `<span>${esc(t('fleet.perDayToday', { price: money(today) }))}</span>` : ''}
              ${tariff?.tiers ? `<button type="button" class="btn btn--small" data-car-calc="${esc(car.id)}">🧮 ${esc(t('pr.calcOpen'))}</button>` : ''}</div>
          </div>
        </article>`;
    }

    /* ----------------------------------------------------------- «Прайс» */

    async function load() {
      try {
        st.data = (await api('/guest/prices')).prices;
        st.failed = false;
        if (!st.data.seasons.some((s) => String(s.id) === String(st.season))) st.season = st.data.currentSeason ?? st.data.seasons[0]?.id ?? null;
      } catch {
        st.failed = true;
      }
      ctx.rerender();
    }

    const dm = (md) => `${md.slice(3)}.${md.slice(0, 2)}`;

    function table() {
      const p = st.data;
      const season = p.seasons.find((s) => String(s.id) === String(st.season)) || p.seasons[0];
      if (!season || !p.models.length) return '';
      const chips = p.seasons.map((s) => `<button type="button" class="chip" data-gs-season="${esc(s.id)}" aria-pressed="${s.id === season.id}">
        <span class="cab-dot" style="background:${esc(s.color || '#888')}"></span>${esc(ctx.seasonName(s.name))}${s.id === p.currentSeason ? ` · ${esc(t('cab.now'))}` : ''}</button>`).join('');
      const rows = TYPES.map((type) => {
        const list = p.models.filter((m) => (m.type || 'car') === type && m.rates[season.id]);
        if (!list.length) return '';
        return `<tr class="cab-prices__type"><th colspan="${p.tiers.length + 2}">${TYPE_ICON[type]} ${esc(t(`types.${type}`))}</th></tr>` + list.map((m) => {
          const r = m.rates[season.id];
          return `<tr><th scope="row">${esc(m.model)}</th>${r.tiers.map((v) => `<td class="num">${v ? esc(money(v)) : '—'}</td>`).join('')}<td class="num">${r.deposit ? esc(money(r.deposit)) : '—'}</td></tr>`;
        }).join('');
      }).join('');
      return `
        <section class="card cab-sec gs-prices" aria-labelledby="gs-prices">
          <h3 id="gs-prices">🏷 ${esc(t('cab.prices'))}</h3>
          <div class="chips cab-seasons">${chips}</div>
          <p class="cab-tip">${esc(t('gs.pricesTip', { periods: season.periods.map((x) => `${dm(x.from)}–${dm(x.to)}`).join(', ') }))}</p>
          <div class="cab-table"><table class="cab-prices">
            <thead><tr><th>${esc(t('cab.th.model'))}</th>${p.tiers.map((x) => `<th class="num">${esc(x)} ${esc(t('unit.d'))}</th>`).join('')}<th class="num">${esc(t('cab.th.deposit'))}</th></tr></thead>
            <tbody>${rows}</tbody>
          </table></div>
        </section>`;
    }

    function render() {
      if (st.failed && !st.data) return `<div class="card empty">${esc(t('app.loadFailed'))}</div>`;
      if (!st.data) return ctx.loading();
      return `<div class="gs">${free.html()}${calc.html()}${table()}</div>`;
    }

    function onClick(event) {
      if (free.onClick(event) || calc.onClick(event)) return true;
      const season = event.target.closest('[data-gs-season]');
      if (!season) return false;
      st.season = season.dataset.gsSeason;
      ctx.rerender();
      return true;
    }

    // Пока считают в калькуляторе, фоновое обновление «Прайс» не перерисовывает
    const canRefresh = () => !document.activeElement?.closest?.('[data-calc-box] input, [data-calc-box] select, [data-fd-box] input');

    return { load, render, renderCar, onClick, onInput: (e) => free.onInput(e) || calc.onInput(e), onChange: (e) => free.onChange(e) || calc.onChange(e), onSubmit: () => false, canRefresh };
  }

  window.STAFF_GUEST = { create, TABS };
})();
