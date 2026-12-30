/*
 * Калькулятор аренды — общий для всех, кто видит цены: вкладка «Прайс», «Кабинет»
 * агента и партнёра, карточка машины в «Парке». Модель (или одна машина) и даты →
 * сумма: каждый день по своему сезону, ступень цены — по длине всей аренды, залог —
 * по сезону дня выдачи; день выдачи и день возврата оплачиваются оба. Считает сервер
 * (/price/quote) — так же, как бот. Тексты — i18n (pr.calc*).
 * Подбор моделей на даты и по бюджету — отдельный блок «Что свободно на даты» (freeboard.js): оттуда
 * модель и даты приходят сюда (show).
 */
(function () {
  'use strict';

  const DAY_MS = 86400000;
  const CAL_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3.5 10h17M8 3v4M16 3v4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M7.5 13.5h2v2h-2zM11 13.5h2v2h-2zM14.5 13.5h2v2h-2zM7.5 17h2v1.5h-2zM11 17h2v1.5h-2z" fill="currentColor"/></svg>';
  const bkkToday = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
  const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
  const isoOk = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
  const dmIso = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
  const dmyIso = (iso) => `${dmIso(iso)}.${iso.slice(0, 4)}`;
  const clampDays = (n) => Math.max(1, Math.min(365, Math.round(n) || 1));

  /** Текст на цветной полосе сезона: тёмный на светлом цвете, белый на тёмном */
  function inkOn(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return '#fff';
    const n = parseInt(m[1], 16);
    const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
    return lum > 0.62 ? '#0f1b2a' : '#fff';
  }

  /**
   * ctx — { api, t, esc, money, seasonName, locale? };
   * opts.key — имя калькулятора на экране; opts.models() — названия моделей для списка;
   * opts.narrow — узкое место (колонка «Кабинета», окно): поля в две колонки
   */
  function create(ctx, opts) {
    const { api, t, esc } = ctx;
    const money = (n) => ctx.money(n);
    // plate — одна машина (карточка в «Парке»): без выбора модели, цена этой машины
    const c = { model: '', plate: '', label: '', from: bkkToday(), n: 7, result: null, error: null, cal: false, seq: 0 };
    const sel = `[data-calc-box="${opts.key}"]`;
    const box = () => document.querySelector(sel);
    const partColor = (p) => p.color || '#8a96a8';
    const partName = (p) => ctx.seasonName(p.season || '—');

    function html({ title = t('pr.calc') } = {}) {
      const to = isoOk(c.from) && c.n >= 1 ? addDays(c.from, c.n) : '';
      const listed = opts.models ? opts.models() : [];
      const models = c.model && !listed.includes(c.model) ? [...listed, c.model] : listed;
      const pick = c.plate
        ? `<div class="field pr-calc__model"><span>${esc(t('pr.calcCar'))}</span><b class="pr-calc__car">${esc(c.label || c.model)}</b></div>`
        : `<label class="field pr-calc__model"><span>${esc(t('pr.model'))}</span><select class="search" data-pr-calc-model>
            <option value="">—</option>${models.map((m) => `<option${m === c.model ? ' selected' : ''}>${esc(m)}</option>`).join('')}</select></label>`;
      return `<section class="card pr-calc${opts.narrow ? ' pr-calc--narrow' : ''}" data-calc-box="${esc(opts.key)}">
        ${title ? `<h3>${esc(title)}</h3>` : ''}
        <div class="pr-calc__form">
          ${pick}
          <label class="field"><span>${esc(t('pr.calcFrom'))}</span><input class="search" type="date" data-pr-calc-from value="${esc(c.from)}"></label>
          <div class="field"><span>${esc(t('pr.calcN'))}</span><div class="pr-calc__days">
            <button type="button" class="btn" data-pr-calc-step="-1" aria-label="${esc(t('pr.calcLess'))}">−</button>
            <input class="search" inputmode="numeric" data-pr-calc-n value="${esc(c.n)}" aria-label="${esc(t('pr.calcN'))}">
            <button type="button" class="btn" data-pr-calc-step="1" aria-label="${esc(t('pr.calcMore'))}">+</button></div></div>
          <label class="field"><span>${esc(t('pr.calcTo'))}</span><input class="search" type="date" data-pr-calc-to value="${esc(to)}"></label>
        </div>
        <div class="pr-calc__quick"><span>${esc(t('pr.calcQuick'))}</span>${[7, 14, 30, 60].map((n) => `<button type="button" class="btn btn--small" data-pr-calc-set="${n}" aria-pressed="${c.n === n}">${n}</button>`).join('')}</div>
        <div class="pr-calc__out" data-pr-calc-out>${out()}</div>
      </section>`;
    }

    function out() {
      if (!isoOk(c.from) || !(c.n >= 1)) return `<p class="md-status is-error">${esc(t('pr.badDates'))}</p>`;
      const to = addDays(c.from, c.n);
      const rule = `<p class="muted jr-small">${esc(t('pr.calcRule', { from: dmyIso(c.from), n: c.n, to: dmyIso(to), days: c.n + 1 }))}</p>`;
      if (!c.model && !c.plate) return `${rule}<p class="muted">${esc(t('pr.calcPick'))}</p>`;
      if (c.error) return `${rule}<p class="md-status is-error">${esc(c.error)}</p>`;
      const r = c.result;
      if (!r || (r.plate || '') !== c.plate || (!c.plate && r.model !== c.model) || r.from !== c.from || r.to !== to) return `${rule}<p class="muted">${esc(t('pr.calcBusy'))}</p>`;
      if (!r.quote || !r.parts?.length) return `${rule}<p class="muted">${esc(t('pr.calcNone'))}</p>`;
      const q = r.quote;
      const days = r.days;
      // Полоса: отрезки сезонов по числу дней, под ней — линейка с датами начала, стыков и конца
      const strip = r.parts.map((p) => `<div class="pr-calc__seg" style="flex:${p.days} 1 0;background:${esc(partColor(p))};color:${inkOn(partColor(p))}" title="${esc(`${partName(p)}: ${p.days} × ${money(p.price)}`)}">
        <b>${esc(partName(p))}</b><span>${esc(`${p.days} × ${money(p.price)}`)}</span></div>`).join('');
      const step = days <= 20 ? 1 : days <= 70 ? 7 : 14;
      const ticks = [];
      for (let i = step; i < days; i += step) ticks.push(`<i style="left:${(i / days) * 100}%"></i>`);
      const labels = [`<span class="is-l" style="left:0">${esc(dmIso(r.from))}</span>`, `<span class="is-r" style="left:100%">${esc(dmIso(r.to))}</span>`];
      let at = 0;
      r.parts.slice(0, -1).forEach((p) => {
        at += p.days;
        const x = at / days;
        ticks.push(`<i class="is-big" style="left:${x * 100}%"></i>`);
        if (x > 0.14 && x < 0.86) labels.push(`<span style="left:${x * 100}%">${esc(dmIso(addDays(r.from, at)))}</span>`);
      });
      const tierList = r.tiers || [];
      const tiers = tierList.map((label, i) => `<div class="${i === r.tier ? 'is-on' : ''}">${esc(label)}</div>`).join('');
      const rows = r.parts.map((p) => `<tr><td><i class="pr-calc__dot" style="background:${esc(partColor(p))}"></i>${esc(partName(p))}<small>${esc(dmIso(p.from))}${p.days > 1 ? `–${esc(dmIso(p.to))}` : ''}</small></td>
        <td>${esc(`${p.days} × ${money(p.price)}`)}</td><td>${esc(money(p.sum))}</td></tr>`).join('');
      const formula = r.parts.map((p) => `${p.days} × ${money(p.price)}`).join(' + ');
      const first = r.parts[0];
      return `${rule}
        <div class="pr-calc__total"><b>${esc(money(q.total))}</b>
          <span>${esc(t('pr.calcPay', { days }))}</span><span>${esc(t('pr.calcAvg', { sum: money(q.perDay) }))}</span>
          ${q.deposit ? `<span>${esc(t('pr.calcDep', { sum: money(q.deposit) }))}</span>` : ''}
          <button type="button" class="btn pr-calc__calbtn" data-pr-calc-cal aria-pressed="${c.cal}" title="${esc(t('pr.calcCal'))}" aria-label="${esc(t('pr.calcCal'))}">${CAL_ICON}</button></div>
        <div><div class="pr-calc__strip">${strip}</div><div class="pr-calc__ruler">${ticks.join('')}${labels.join('')}</div></div>
        ${c.cal ? calendarHtml(r) : ''}
        ${tiers ? `<div class="pr-calc__tierbox"><p class="muted jr-small">${esc(t('pr.calcTier', { days, tier: tierList[r.tier] || '' }))}</p><div class="pr-calc__tiers">${tiers}</div></div>` : ''}
        <div class="pr-calc__tablewrap"><table class="pr-calc__table">
          <thead><tr><th>${esc(t('pr.calcSeason'))}</th><th>${esc(t('pr.calcDxP'))}</th><th>${esc(t('pr.calcSum'))}</th></tr></thead>
          <tbody>${rows}</tbody>
          <tfoot><tr><td>${esc(t('pr.calcTotal', { days }))}</td><td class="is-formula">${esc(formula)}</td><td>${esc(money(q.total))}</td></tr></tfoot>
        </table></div>
        ${q.deposit ? `<p class="pr-calc__dep">${esc(t('pr.calcDepWhy', { sum: money(q.deposit), season: partName(first), date: dmIso(first.from) }))}</p>` : ''}`;
    }

    /** Календарь аренды: месяцы, дни в цвете сезона с ценой дня; рамка — день выдачи и день возврата */
    function calendarHtml(r) {
      const loc = ctx.locale ? ctx.locale() : 'ru-RU';
      const monthName = new Intl.DateTimeFormat(loc, { month: 'long', year: 'numeric', timeZone: 'UTC' });
      const wdName = new Intl.DateTimeFormat(loc, { weekday: 'short', timeZone: 'UTC' });
      // 1 января 2024 — понедельник
      const head = Array.from({ length: 7 }, (_, i) => `<div class="pr-cal__wd">${esc(wdName.format(new Date(Date.UTC(2024, 0, 1 + i))))}</div>`).join('');
      const partOf = (iso) => r.parts.find((p) => iso >= p.from && iso <= p.to);
      const months = [];
      let y = Number(r.from.slice(0, 4));
      let m = Number(r.from.slice(5, 7));
      const endKey = r.to.slice(0, 7);
      for (let guard = 0; guard < 14; guard++) {
        const key = `${y}-${String(m).padStart(2, '0')}`;
        if (key > endKey) break;
        const len = new Date(Date.UTC(y, m, 0)).getUTCDate();
        const pad = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
        let cells = '<div class="pr-cal__day is-empty"></div>'.repeat(pad);
        for (let d = 1; d <= len; d++) {
          const iso = `${key}-${String(d).padStart(2, '0')}`;
          const p = iso >= r.from && iso <= r.to ? partOf(iso) : null;
          cells += p
            ? `<div class="pr-cal__day is-in${iso === r.from || iso === r.to ? ' is-edge' : ''}" style="background:${esc(partColor(p))};color:${inkOn(partColor(p))}">${d}<small>${esc(String(p.price))}</small></div>`
            : `<div class="pr-cal__day">${d}</div>`;
        }
        months.push(`<div class="pr-cal__month"><h4>${esc(monthName.format(new Date(Date.UTC(y, m - 1, 1))))}</h4><div class="pr-cal__grid">${head}${cells}</div></div>`);
        if (m === 12) { y += 1; m = 1; } else m += 1;
      }
      return `<div class="pr-cal"><div class="pr-cal__months">${months.join('')}</div><p class="muted jr-small">${esc(t('pr.calcCalNote'))}</p></div>`;
    }

    /** Пересчитать: запрос на сервер (последний ответ побеждает), перерисовать только итог */
    let timer = null;
    function recalc(delay = 0) {
      clearTimeout(timer);
      c.error = null;
      paint();
      if ((!c.model && !c.plate) || !isoOk(c.from) || !(c.n >= 1)) return;
      timer = setTimeout(() => {
        const seq = ++c.seq;
        const who = c.plate ? `plate=${encodeURIComponent(c.plate)}` : `model=${encodeURIComponent(c.model)}`;
        api(`/price/quote?${who}&from=${c.from}&days=${c.n}`)
          .then((r) => { if (seq === c.seq) { c.result = r; paint(); } })
          .catch((err) => { if (seq === c.seq) { c.error = err.code === 'bad_dates' ? t('pr.badDates') : t('pr.loadFailed'); paint(); } });
      }, delay);
    }

    function paint() {
      const root = box();
      if (!root) return;
      const outEl = root.querySelector('[data-pr-calc-out]');
      if (outEl) outEl.innerHTML = out();
      const toEl = root.querySelector('[data-pr-calc-to]');
      if (toEl && isoOk(c.from) && c.n >= 1) toEl.value = addDays(c.from, c.n);
      const nEl = root.querySelector('[data-pr-calc-n]');
      if (nEl && document.activeElement !== nEl) nEl.value = String(c.n);
      root.querySelectorAll('[data-pr-calc-set]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.prCalcSet) === c.n)));
    }

    /** Одна машина (карточка в «Парке») или снова выбор модели (plate пустой) */
    function setCar({ model = '', plate = '', label = '' } = {}) {
      const same = c.plate === plate && c.model === model;
      Object.assign(c, { model, plate, label });
      if (!same) c.result = null;
      recalc();
    }

    /** Модель и даты из блока «Что свободно на даты»: в расчёт и на экран (в списке моделей её может не быть) */
    function show({ model, from, days }) {
      Object.assign(c, { model, from, n: clampDays(days), result: null });
      const root = box();
      const select = root?.querySelector('[data-pr-calc-model]');
      if (select) {
        if (![...select.options].some((o) => o.value === model)) select.add(new Option(model, model));
        select.value = model;
        root.querySelector('[data-pr-calc-from]').value = from;
      }
      recalc();
      root?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    const inside = (event) => Boolean(event.target.closest?.(sel));

    function onClick(event) {
      if (!inside(event)) return false;
      const el = event.target;
      const step = el.closest('[data-pr-calc-step]');
      if (step) { c.n = clampDays(c.n + Number(step.dataset.prCalcStep)); recalc(250); return true; }
      const set = el.closest('[data-pr-calc-set]');
      if (set) { c.n = clampDays(Number(set.dataset.prCalcSet)); recalc(); return true; }
      if (el.closest('[data-pr-calc-cal]')) { c.cal = !c.cal; paint(); return true; }
      return false;
    }

    function onInput(event) {
      if (!inside(event)) return false;
      const el = event.target;
      if (!el.matches('[data-pr-calc-n]')) return false;
      const digits = el.value.replace(/[^\d]/g, '');
      if (digits) { c.n = clampDays(Number(digits)); recalc(300); }
      return true;
    }

    function onChange(event) {
      if (!inside(event)) return false;
      const el = event.target;
      if (el.matches('[data-pr-calc-model]')) { c.model = el.value; recalc(); return true; }
      if (el.matches('[data-pr-calc-from]')) { if (isoOk(el.value)) { c.from = el.value; recalc(); } return true; }
      if (el.matches('[data-pr-calc-to]')) {
        // Выбрали день возврата — дней = разница дат (с 20.01 по 03.02 — 14 дней, к оплате 15)
        if (isoOk(el.value) && isoOk(c.from)) {
          const n = daysBetween(c.from, el.value);
          if (n >= 1) c.n = clampDays(n);
          recalc();
        }
        return true;
      }
      // Ушли из поля «Дней» — показать число, по которому считаем (итог не перерисовываем: под нажатием кнопка)
      if (el.matches('[data-pr-calc-n]')) { el.value = String(c.n); return true; }
      return false;
    }

    return { html, setCar, show, recalc, onClick, onInput, onChange };
  }

  window.STAFF_CALC = { create };
})();
