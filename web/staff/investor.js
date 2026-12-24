/*
 * Инвесторы (сервер — server/src/investor.js, решение владельца 24.12). Три экрана на одних и тех же частях:
 *   create  — вкладка «Инвестор»: кабинет инвестора «📈 Мои машины» (владелец и админ открывают его для просмотра);
 *   finance — «Финансы» → «📈 Инвесторы»: ожидается, задолженность, расчёт по каждому, «Записать выплату» (владелец и админ);
 *   report  — «📊 Отчёт по машине» из карточки техники: доходы, все расходы, доля инвестора, прибыль (владелец и админ).
 * Период везде выбирается одинаково: месяц, квартал, (полгода,) год или свои даты.
 * Инвестор видит аренду, свой процент и свои расходы; клиентов, допов, топлива и такси в кабинете нет.
 * Тексты — trRu (словари tr.<язык>.js).
 */
(function () {
  'use strict';

  const TYPE_ICON = { scooter: '🛵', motorcycle: '🏍', car: '🚗' };
  const tr = (s, p) => window.trRu(s, p);
  const BKK = 7 * 3600000;
  const todayIso = () => new Date(Date.now() + BKK).toISOString().slice(0, 10);
  const shift = (m, n) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7);
  const lastDay = (m) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const dm = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : '…');
  const locale = () => window.STAFF_LOCALE || 'ru-RU';
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const num = (n) => new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 }).format(Math.abs(Math.round(n || 0)));
  const money = (n) => `${Math.round(n || 0) < 0 ? '−' : ''}${num(n)}\u00a0฿`;
  /** Даты аренды; без даты возврата — «с 12.11» */
  const dates = (from, to) => (to ? `${dm(from)} – ${dm(to)}` : tr('с {date}', { date: dm(from) }));
  const minus = (n) => money(-Math.round(n || 0));
  const monthOf = (m, year = true) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString(locale(), { month: 'long', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
  /** «ноября» — для «с ноября»: месяц из даты «1 ноября» */
  const monthFrom = (m) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString(locale(), { day: 'numeric', month: 'long', timeZone: 'UTC' }).replace(/\d+/g, '').trim();
  const tone = (n) => (Math.round(n || 0) < 0 ? 'bad' : 'good');
  const daysOf = (a, b) => (b % 10 === 1 && b % 100 !== 11 ? tr('{a} из {b} дня', { a, b }) : tr('{a} из {b} дней', { a, b }));

  /** Экран перерисовали, пока человек печатал: вернуть курсор в то же поле (набранное хранит сама форма) */
  function keepFocus() {
    const el = document.activeElement;
    const form = el?.closest?.('[data-iv-pay], [data-ivp-own]');
    if (!form || !el.name) return;
    const sel = `${form.dataset.ivPay ? `[data-iv-pay="${form.dataset.ivPay}"]` : `[data-ivp-own="${form.dataset.ivpOwn}"]`} [name="${el.name}"]`;
    const pos = el.selectionStart;
    requestAnimationFrame(() => {
      const box = document.querySelector(sel);
      if (!box || box === document.activeElement) return;
      box.focus();
      try { box.setSelectionRange(pos, pos); } catch { /* поле с датой */ }
    });
  }

  /* ------------------------------------------------------------ Период */

  const STEP = { month: 1, quarter: 3, half: 6, year: 12 };
  const MODES = { month: 'Месяц', quarter: 'Квартал', half: 'Полгода', year: 'Год', own: 'Свой период' };

  function makePeriod(name, modes, onChange) {
    const p = { mode: 'month', anchor: todayIso().slice(0, 7), from: '', to: '' };
    // Набранные, но ещё не показанные даты «Своего периода»
    let draft = null;
    function read() {
      const form = document.querySelector(`[data-ivp-own="${name}"]`);
      if (form) draft = { from: form.elements.from.value, to: form.elements.to.value };
    }
    // Начало квартала, полугодия, года — по календарю
    const start = () => {
      const step = STEP[p.mode];
      const m = Number(p.anchor.slice(5, 7)) - 1;
      return shift(p.anchor, -(m % step));
    };
    const range = () => {
      if (p.mode === 'own') return { from: p.from, to: p.to };
      const a = start();
      return { from: `${a}-01`, to: lastDay(shift(a, STEP[p.mode] - 1)) };
    };
    function label() {
      const a = start();
      const y = a.slice(0, 4);
      if (p.mode === 'month') return cap(monthOf(a));
      if (p.mode === 'quarter') return tr('{n} квартал {y}', { n: Math.floor((Number(a.slice(5, 7)) - 1) / 3) + 1, y });
      if (p.mode === 'half') return a.slice(5, 7) === '01' ? tr('1-е полугодие {y}', { y }) : tr('2-е полугодие {y}', { y });
      return y;
    }
    /** shown — период, который посчитал сервер ({ from, to, open }); min — с какого месяца есть данные */
    function html(esc, shown, min = '') {
      const chips = modes.map((id) => `<button type="button" class="chip" data-ivp-mode="${id}" aria-pressed="${p.mode === id}">${esc(tr(MODES[id]))}</button>`).join('');
      if (p.mode === 'own') {
        return `<div class="chips">${chips}</div><form class="iv-own" data-ivp-own="${name}">
          <label>${esc(tr('с'))} <input class="search" type="date" name="from" value="${esc(draft?.from ?? p.from)}" required></label>
          <label>${esc(tr('по'))} <input class="search" type="date" name="to" value="${esc(draft?.to ?? p.to)}" required></label>
          <button type="submit" class="btn btn--small btn--primary">${esc(tr('Показать'))}</button></form>`;
      }
      const r = range();
      const now = todayIso();
      const open = shown?.open ? (p.mode === 'month' ? tr('месяц ещё идёт') : tr('период ещё идёт')) : '';
      const dates = shown && p.mode !== 'month' ? `${dm(shown.from)}.${shown.from.slice(0, 4)} – ${dm(shown.to)}.${shown.to.slice(0, 4)}` : '';
      return `<div class="chips">${chips}</div><div class="iv-nav">
        <button type="button" class="btn btn--small" data-ivp-go="-1" aria-label="${esc(tr('Раньше'))}"${min && r.from <= `${min}-01` ? ' disabled' : ''}>◀</button>
        <b>${esc(label())}</b>
        <button type="button" class="btn btn--small" data-ivp-go="1" aria-label="${esc(tr('Позже'))}"${r.to >= lastDay(now.slice(0, 7)) ? ' disabled' : ''}>▶</button>
        <span class="muted jr-small">${esc([dates, open].filter(Boolean).join(' · '))}</span></div>`;
    }
    function onClick(target) {
      const mode = target.closest('[data-ivp-mode]');
      if (mode) {
        const next = mode.dataset.ivpMode;
        if (next === 'own' && p.mode !== 'own') Object.assign(p, range());
        draft = null;
        p.mode = next;
        onChange();
        return true;
      }
      const go = target.closest('[data-ivp-go]');
      if (go) { p.anchor = shift(start(), Number(go.dataset.ivpGo) * STEP[p.mode]); onChange(); return true; }
      return false;
    }
    function onSubmit(target) {
      const form = target.closest('[data-ivp-own]');
      if (!form) return false;
      const { from, to } = form.elements;
      if (from.value && to.value) { [p.from, p.to] = [from.value, to.value].sort(); draft = null; form.remove(); onChange(); }
      return true;
    }
    return { html, read, onClick, onSubmit, params: range, reset: () => { draft = null; Object.assign(p, { mode: 'month', anchor: todayIso().slice(0, 7), from: '', to: '' }); } };
  }

  /* ------------------------------------------------------------ Общие части */

  const line = (esc, label, value, { cls = '', sub = '' } = {}) => `<div class="iv-line${cls ? ` iv-line--${cls}` : ''}"><span>${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ''}</span><b>${esc(value)}</b></div>`;
  const tile = (esc, label, value, cls = '', sub = '') => `<div class="card iv-tile${cls ? ` iv-tile--${cls}` : ''}"><span>${esc(label)}</span><b>${esc(value)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`;
  const pctText = (r) => (r.percents?.length > 1 ? '' : ` ${r.percent} %`);
  const catName = (x) => tr(x.label || x.cat);

  /** Расходы инвестора одной строкой: «страховка 20 701 ฿, мойка 250 ฿; ремонт 3 000 ฿ оплатил клиент» */
  function costsText(rows) {
    const mine = new Map();
    const client = new Map();
    for (const x of rows.flatMap((r) => r.costItems)) {
      const name = catName(x).toLowerCase();
      if (x.sum - x.covered > 0) mine.set(name, (mine.get(name) || 0) + x.sum - x.covered);
      if (x.covered > 0) client.set(name, (client.get(name) || 0) + x.covered);
    }
    return [[...mine].map(([n, s]) => `${n} ${money(s)}`).join(', '), [...client].map(([n, s]) => tr('{what} {sum} оплатил клиент', { what: n, sum: money(s) })).join(', ')].filter(Boolean).join('; ');
  }

  /** Квартал или год захватывает и месяц до начала расчётов */
  const mixedTip = (esc, since) => `<p class="cab-tip">${esc(tr('В этот период входит и время до {date} — оно только для сравнения, в задолженность не входит.', { date: new Date(`${since}-01T12:00:00Z`).toLocaleDateString(locale(), { day: 'numeric', month: 'long', timeZone: 'UTC' }) }))}</p>`;

  /** Машина инвестора за период: аренды, доля, расходы, итог. mine — глазами инвестора («Ваши 60 %») */
  function carCard(esc, r, { mine, now = null, notes = false }) {
    const groups = new Map();
    for (const x of r.rentItems) {
      const back = x.sum < 0;
      const k = `${back ? 'back' : 'rent'}:${x.from || `d${x.day}`}`;
      const g = groups.get(k) || groups.set(k, { back, from: x.from, to: x.to, day: x.day, sum: 0 }).get(k);
      g.sum += x.sum;
    }
    const rents = [...groups.values()].sort((a, b) => (a.from || a.day).localeCompare(b.from || b.day)).map((g) => {
      const when = g.from ? dates(g.from, g.to) : dm(g.day);
      return line(esc, g.back ? tr('Возврат за аренду {when}', { when }) : g.from ? tr('Аренда {when}', { when }) : tr('Аренда, оплата {when}', { when }), money(g.sum), { cls: g.back ? 'bad' : '' });
    }).join('');
    // Аренда шла и в этом периоде, а деньги за неё пришли в другом. Закрытая без даты возврата —
    // обычно отметка о возврате или замене, а не отдельная аренда: не показываем
    const paidOther = r.rentals.filter((x) => (x.to || x.active) && ![...groups.values()].some((g) => g.from === x.from)).map((x) => dates(x.from, x.to));
    const costs = r.costItems.map((x) => line(esc, `${catName(x)}, ${dm(x.day)}`, minus(x.sum - x.covered), {
      cls: x.sum - x.covered > 0 ? 'bad' : 'muted',
      sub: [x.covered > 0 ? (x.covered >= x.sum ? tr('{sum} оплатил клиент', { sum: money(x.sum) }) : tr('ещё {sum} оплатил клиент', { sum: money(x.covered) })) : '', notes ? x.text || '' : ''].filter(Boolean).join(' · ')
    })).join('');
    const use = [tr('В аренде {days}', { days: daysOf(r.rentedDays, r.days) }), now?.status === 'rent' ? (now.until ? tr('сейчас в аренде до {date}', { date: dm(now.until) }) : tr('сейчас в аренде')) : '', r.sold ? tr('продана') : ''].filter(Boolean).join(' · ');
    return `<article class="card iv-card">
      <header><h4>${TYPE_ICON[r.type] || ''} ${esc(r.model)} <span class="car__plate">#${esc(r.plate)}</span></h4><p class="muted jr-small">${esc(use)}</p></header>
      ${rents || `<p class="muted jr-small">${esc(tr('Оплат за аренду в этом периоде нет.'))}</p>`}
      ${paidOther.length ? `<p class="muted jr-small">${esc(tr('Оплата в другом месяце: {list}', { list: paidOther.join(', ') }))}</p>` : ''}
      ${line(esc, `${mine ? tr('Ваши') : tr('Доля')}${pctText(r)}`, money(r.share))}
      ${costs}
      ${line(esc, tr('Итого'), money(r.net), { cls: `total iv-line--${tone(r.net)}`, sub: r.net < 0 ? (r.rule === 'zero' ? tr('минус обнуляется') : tr('минус перейдёт на следующий месяц')) : '' })}
    </article>`;
  }

  /** Выплаты и форма «Записать выплату» (владелец, админ) — общие для «Финансов» и просмотра кабинета */
  function makePayouts(ctx, reload) {
    const { api, esc } = ctx;
    const st = { id: null, form: {}, same: null, sameFor: '', msg: null, busy: false };
    const formKey = () => `${st.form.amount}|${st.form.date}`;
    const read = () => {
      const form = document.querySelector('[data-iv-pay]');
      if (form && Number(form.dataset.ivPay) === st.id) st.form = Object.fromEntries(new FormData(form));
    };
    function open(id, amount) {
      st.id = st.id === id ? null : id;
      Object.assign(st, { form: { amount: amount > 0 ? String(amount) : '', date: todayIso(), method: '', note: '' }, same: null, msg: null });
    }
    function form(id) {
      if (st.msg && st.msg.id === id && st.id !== id) return `<p class="cab-msg cab-msg--ok" role="status">${esc(st.msg.text)}</p>`;
      if (st.id !== id) return '';
      const v = st.form;
      const field = (name, label, extra) => `<label class="field"><span>${esc(label)}</span><input class="search" name="${name}" value="${esc(v[name] || '')}" ${extra}></label>`;
      return `<form class="cab-pay iv-pay" data-iv-pay="${id}" novalidate>
        <div class="cab-pay__grid">
          ${field('amount', tr('Сумма, ฿'), 'inputmode="numeric" required')}${field('date', tr('Дата'), 'type="date"')}
          ${field('method', tr('Способ'), `maxlength="60" placeholder="${esc(tr('наличные, перевод'))}"`)}${field('note', tr('Комментарий'), 'maxlength="300"')}
        </div>
        ${st.same ? `<p class="cab-msg cab-msg--error" role="alert">${esc(tr('Похоже, эта выплата уже записана по записи бухгалтера: {sum}, {date}. Записать ещё одну?', { sum: money(st.same.amount), date: dm(st.same.date) }))}</p>` : ''}
        ${st.msg?.id === id ? `<p class="cab-msg cab-msg--error" role="alert">${esc(st.msg.text)}</p>` : ''}
        <div class="cab-actions"><button type="submit" class="btn btn--primary btn--small"${st.busy ? ' disabled' : ''}>${esc(st.same ? tr('Да, это ещё одна') : tr('Записать выплату'))}</button>
          <button type="button" class="btn btn--small" data-iv-pay-close>${esc(tr('Отмена'))}</button></div>
        <p class="muted jr-small">${esc(tr('Выплату, которую внесёт бухгалтер, Аналитик запишет сам — второй раз она не посчитается.'))}</p>
      </form>`;
    }
    const list = (payouts, full) => (payouts.length ? `<ul class="cab-payouts">${payouts.map((p) => `<li><b>${esc(money(p.amount))}</b> · ${esc(dm(p.date))}${p.method ? ` · ${esc(p.method)}` : ''}${p.auto ? ` · 🔎 ${esc(tr('по записи бухгалтера'))}` : ''}${p.note ? ` · ${esc(p.note)}` : ''}
      ${full ? `<button type="button" class="link cab-danger" data-iv-paydel="${p.id}">${esc(tr('Удалить'))}</button>` : ''}</li>`).join('')}</ul>`
      : `<p class="cab-muted">${esc(tr('Выплат пока не было.'))}</p>`);
    async function save(el) {
      read();
      const id = Number(el.dataset.ivPay);
      st.busy = true;
      st.msg = null;
      try {
        const r = await api('/investor/payout', { body: { staffId: id, ...st.form, force: Boolean(st.same) && st.sameFor === formKey() } });
        // «Да, это ещё одна» — только про эту сумму и дату: изменили — проверяем заново
        if (r.ok === false) { st.same = r.same; st.sameFor = formKey(); }
        else { st.id = null; st.same = null; st.msg = { id, text: tr('Выплата записана.') }; }
      } catch (err) {
        st.msg = { id, text: err.code === 'bad_amount' ? tr('Укажите сумму числом.') : tr('Не удалось записать выплату. Проверьте связь и попробуйте ещё раз.') };
      }
      st.busy = false;
      await reload();
    }
    async function remove(id) {
      if (!window.confirm(tr('Удалить эту выплату? Сумма вернётся в задолженность.'))) return;
      try { await api('/investor/payout/delete', { body: { id } }); } catch { /* ниже — перечитаем */ }
      await reload();
    }
    function onClick(target) {
      if (target.closest('[data-iv-pay-close]')) { st.id = null; ctx.rerender(); return true; }
      const go = target.closest('[data-iv-pay-open]');
      if (go) { open(Number(go.dataset.ivPayOpen), Number(go.dataset.amount) || 0); ctx.rerender(); return true; }
      const del = target.closest('[data-iv-paydel]');
      if (del) { remove(Number(del.dataset.ivPaydel)); return true; }
      return false;
    }
    function onSubmit(target) {
      const el = target.closest('[data-iv-pay]');
      if (!el) return false;
      if (!st.busy) save(el);
      return true;
    }
    return { form, list, read, onClick, onSubmit };
  }

  /* ------------------------------------------------------------ Кабинет */

  function create(ctx) {
    const { api, esc } = ctx;
    const st = { data: null, failed: null, staff: null };
    const period = makePeriod('cab', ['month', 'quarter', 'year', 'own'], () => load());
    const pay = makePayouts(ctx, () => load());

    async function load(staff = st.staff) {
      st.staff = staff || null;
      try {
        const params = new URLSearchParams({ lang: ctx.lang(), ...period.params() });
        if (st.staff) params.set('staff', st.staff);
        st.data = await api(`/investor?${params}`);
        st.failed = null;
      } catch (err) {
        st.failed = err.code === 'no_cabinet' ? tr('Кабинет инвестора ещё не настроен. Обратитесь к админу.') : tr('Не удалось загрузить кабинет. Проверьте связь и нажмите «Обновить».');
      }
      ctx.rerender();
    }

    function render() {
      keepFocus();
      pay.read();
      period.read();
      if (st.failed) return `<div class="inv"><div class="card empty">${esc(st.failed)}</div></div>`;
      const d = st.data;
      if (!d) return `<div class="inv"><div class="card empty">${esc(tr('Загружаем…'))}</div></div>`;
      const t = d.totals;
      const now = new Map(d.fleet.map((c) => [c.plate, c]));
      const open = d.period.open;
      return `<div class="inv">
        ${d.preview ? `<div class="cab-preview" role="status"><span>👁 ${esc(tr('Просмотр кабинета так, как его видит {name}', { name: d.investor.name }))}</span>
          <button type="button" class="btn btn--small" data-inv-close>✕ ${esc(tr('Закрыть'))}</button></div>` : ''}
        <header class="iv-head"><h2>📈 ${esc(d.investor.name)}</h2><p class="muted">${esc(tr('{n} % от аренды', { n: d.investor.percent }))}</p></header>
        ${period.html(esc, d.period, d.first)}
        ${d.compare ? `<p class="cab-tip">${esc(tr('Этот период был до начала расчётов — только для сравнения.'))}</p>` : d.mixed ? mixedTip(esc, d.investor.since) : ''}
        <div class="iv-tiles">
          ${tile(esc, tr('Аренда'), money(t.rent))}
          ${tile(esc, new Set(d.rows.map((r) => r.percent)).size === 1 ? tr('Ваши {n} %', { n: d.rows[0].percent }) : tr('Ваша доля'), money(t.share))}
          ${tile(esc, tr('Ваши расходы'), minus(t.costs), t.costs > 0 ? 'bad' : '')}
          ${tile(esc, open ? tr('Ожидается') : tr('По расчёту'), money(t.amount), t.amount < 0 ? 'main-bad' : 'main')}
        </div>
        ${d.rows.length ? `<div class="iv-cars">${d.rows.map((r) => carCard(esc, r, { mine: true, now: open ? now.get(r.plate) : null, notes: d.preview })).join('')}</div>` : `<div class="card empty">${esc(tr('Машины ещё не закреплены.'))}</div>`}
        ${past(d)}
        ${d.canPay ? `<section class="card iv-card"><h4>💸 ${esc(tr('Выплаты'))}</h4>${pay.list(d.payouts, true)}
          <div><button type="button" class="btn btn--small" data-iv-pay-open="${d.investor.id}" data-amount="${d.money.debt}">${esc(tr('Записать выплату'))}</button></div>${pay.form(d.investor.id)}</section>` : ''}
      </div>`;
    }

    /** Прошлые месяцы — «по расчёту»; выплаты — когда они есть */
    function past(d) {
      const months = d.months.filter((m) => m.status !== 'open');
      if (!months.length && !d.payouts.length) return '';
      const rows = months.map((m) => line(esc, m.status === 'compare' ? tr('{month}, для сравнения', { month: cap(monthOf(m.month)) }) : tr('{month}, по расчёту', { month: cap(monthOf(m.month)) }), money(m.amount), {
        cls: m.status === 'compare' ? 'muted' : m.amount < 0 ? 'bad' : '',
        sub: m.status === 'paid' && m.amount > 0 ? tr('выплачено') : m.status === 'debt' && m.left < m.amount ? tr('выплачено {sum}', { sum: money(m.amount - m.left) }) : ''
      })).join('');
      return `<section class="card iv-card"><h4>${esc(tr('Прошлые месяцы'))}</h4>${rows}
        ${d.payouts.length && !d.canPay ? `<h4>💸 ${esc(tr('Выплаты'))}</h4>${pay.list(d.payouts, false)}` : ''}
        ${months.some((m) => m.status === 'debt') ? `<p class="muted jr-small">${esc(tr('Выплаты сверяются.'))}</p>` : ''}</section>`;
    }

    function onClick(event) {
      const el = event.target;
      if (el.closest('[data-inv-close]')) { ctx.closePreview(); return true; }
      return period.onClick(el) || pay.onClick(el);
    }
    function onSubmit(event) {
      const hit = event.target.closest?.('[data-ivp-own], [data-iv-pay]');
      if (!hit) return false;
      event.preventDefault();
      return period.onSubmit(hit) || pay.onSubmit(hit);
    }
    const canRefresh = () => !document.activeElement?.closest?.('.inv input, .inv form');
    return { load, render, onClick, onSubmit, canRefresh, reset: () => { st.data = null; period.reset(); } };
  }

  /* ------------------------------------------------------------ «Финансы» → «📈 Инвесторы» */

  function finance(ctx) {
    const { api, esc } = ctx;
    const st = { data: null, failed: false, loading: false, open: new Set(), seq: 0 };
    const period = makePeriod('fin', ['month', 'quarter', 'year', 'own'], () => load());
    const pay = makePayouts(ctx, () => load());

    async function load() {
      if (!ctx.isBoss?.()) return;
      const seq = ++st.seq;
      st.loading = true;
      ctx.rerender();
      try {
        const data = await api(`/finance/investors?${new URLSearchParams(period.params())}`);
        if (seq !== st.seq) return;
        st.data = data;
        st.failed = false;
      } catch {
        if (seq !== st.seq) return;
        st.failed = !st.data;
      }
      st.loading = false;
      ctx.rerender();
    }

    function monthLine(m) {
      const month = cap(monthOf(m.month, m.month.slice(0, 4) !== st.data.current.slice(0, 4)));
      if (m.status === 'open') return line(esc, tr('{month}: ожидается', { month }), money(m.amount), { cls: tone(m.amount) });
      if (m.status === 'compare') return line(esc, tr('{month}: для сравнения', { month }), money(m.amount), { cls: 'muted' });
      if (m.status === 'debt') return line(esc, tr('{month}: задолженность', { month }), money(m.left), { cls: 'debt', sub: m.left !== m.amount ? tr('по расчёту {sum}', { sum: money(m.amount) }) : '' });
      if (m.status === 'minus') return line(esc, tr('{month}: минус перешёл дальше', { month }), money(m.amount), { cls: 'bad' });
      return line(esc, m.amount > 0 ? tr('{month}: выплачено', { month }) : tr('{month}: платить нечего', { month }), money(m.amount), { cls: 'muted' });
    }

    function card(p) {
      const t = p.totals;
      const open = st.open.has(p.id);
      const d = st.data;
      const period1 = d.period.month ? monthOf(d.period.month, d.period.month.slice(0, 4) !== d.current.slice(0, 4)) : '';
      const past = p.months.filter((m) => m.month !== d.period.month);
      return `<article class="card iv-card">
        <header class="iv-top"><h3>${esc(p.name)} · ${p.percent} %</h3><b class="iv-sum iv-sum--${tone(t.amount)}">${esc(money(t.amount))}</b></header>
        <p class="muted jr-small">${esc(p.rows.map((r) => `${r.model} #${r.plate}`).join(', '))}</p>
        ${line(esc, period1 ? tr('Аренда за {month}', { month: period1 }) : tr('Аренда за период'), money(t.rent))}
        ${line(esc, new Set(p.rows.map((r) => r.percent)).size === 1 ? tr('Доля {n} %', { n: p.rows[0].percent }) : tr('Доля'), money(t.share))}
        ${line(esc, tr('Расходы инвестора'), minus(t.costs), { cls: t.costs > 0 ? 'bad' : '', sub: costsText(p.rows) })}
        <hr>
        ${(open ? past : past.slice(0, 3)).map(monthLine).join('')}
        ${p.minus > 0 ? line(esc, tr('Минус переходит дальше'), money(-p.minus), { cls: 'bad' }) : ''}
        ${p.advance > p.minus ? line(esc, tr('Выплачено вперёд'), money(p.advance - p.minus), { cls: 'good' }) : ''}
        ${open ? `<div class="iv-cars">${p.rows.map((r) => carCard(esc, r, { mine: false, notes: true })).join('')}</div><h4>💸 ${esc(tr('Выплаты'))}</h4>${pay.list(p.payouts, true)}` : ''}
        <div class="iv-actions"><button type="button" class="btn btn--small" data-iv-open="${p.id}" aria-expanded="${open}">${esc(open ? tr('Свернуть') : tr('Подробнее'))}</button>
          <button type="button" class="btn btn--small" data-iv-pay-open="${p.id}" data-amount="${p.debt}">${esc(tr('Записать выплату'))}</button></div>
        ${pay.form(p.id)}
      </article>`;
    }

    function render() {
      if (!ctx.isBoss?.()) return '';
      keepFocus();
      pay.read();
      period.read();
      const d = st.data;
      const head = `<h2>📈 ${esc(tr('Инвесторы'))}</h2>`;
      if (!d) return `<section class="iv-fin" id="fin-investors">${head}<div class="empty">${esc(st.failed ? tr('Не удалось загрузить инвесторов.') : tr('Загружаем…'))}</div></section>`;
      if (!d.investors.length) return `<section class="iv-fin" id="fin-investors">${head}<p class="muted jr-small">${esc(tr('Инвесторов с машинами нет. Доля — в «Доступах», инвестор машины — в её карточке.'))}</p></section>`;
      const since = d.investors.map((p) => p.since).sort()[0];
      const past = d.period.to < `${since}-01`;
      const mixed = !past && d.period.from < `${since}-01`;
      return `<section class="iv-fin${st.loading ? ' fin--loading' : ''}" id="fin-investors">${head}
        ${period.html(esc, d.period, d.first)}
        ${past ? `<p class="cab-tip">${esc(tr('Этот период — только для сравнения, в задолженность не входит.'))}</p>` : mixed ? mixedTip(esc, since) : ''}
        <div class="iv-tiles iv-tiles--2">
          ${tile(esc, tr('Ожидается за {month}', { month: monthOf(d.current, false) }), money(d.totals.openAmount), d.totals.openAmount < 0 ? 'main-bad' : 'main')}
          ${tile(esc, tr('Задолженность с {month}', { month: monthFrom(since) }), money(d.totals.debt), d.totals.debt > 0 ? 'debt' : '')}
        </div>
        <div class="iv-list">${d.investors.map(card).join('')}</div>
        <p class="muted jr-small">${esc(tr('Доля считается только от аренды. Ремонт, запчасти, мойка, страховка, техосмотр и годовой налог — расходы инвестора. Допы, топливо и такси — наши, в расчёт не входят.'))}</p>
      </section>`;
    }

    function onClick(event) {
      const el = event.target;
      if (!el.closest('#fin-investors')) return false;
      const open = el.closest('[data-iv-open]');
      if (open) {
        const id = Number(open.dataset.ivOpen);
        if (st.open.has(id)) st.open.delete(id); else st.open.add(id);
        ctx.rerender();
        return true;
      }
      return period.onClick(el) || pay.onClick(el);
    }
    function onSubmit(event) {
      const hit = event.target.closest?.('#fin-investors [data-ivp-own], #fin-investors [data-iv-pay]');
      if (!hit) return false;
      event.preventDefault();
      return period.onSubmit(hit) || pay.onSubmit(hit);
    }
    return { load, render, onClick, onSubmit };
  }

  /* ------------------------------------------------------------ «📊 Отчёт по машине» */

  function report(ctx) {
    const { api, esc } = ctx;
    const st = { plate: null, title: '', data: null, failed: false, loading: false, seq: 0 };
    const period = makePeriod('rep', ['month', 'quarter', 'half', 'year', 'own'], () => load());

    function dialog() {
      let dlg = document.getElementById('iv-report');
      if (dlg) return dlg;
      dlg = document.createElement('dialog');
      dlg.id = 'iv-report';
      dlg.className = 'sheet iv-sheet';
      dlg.addEventListener('click', (event) => {
        if (event.target === dlg || event.target.closest('[data-iv-close]')) { dlg.close(); return; }
        period.onClick(event.target);
      });
      dlg.addEventListener('submit', (event) => { event.preventDefault(); period.onSubmit(event.target); });
      document.body.append(dlg);
      return dlg;
    }

    async function load() {
      const seq = ++st.seq;
      st.loading = true;
      paint();
      try {
        const data = await api(`/fleet/money?${new URLSearchParams({ plate: st.plate, lang: ctx.lang(), ...period.params() })}`);
        if (seq !== st.seq) return;
        st.data = data;
        st.failed = false;
      } catch {
        if (seq !== st.seq) return;
        st.failed = true;
      }
      st.loading = false;
      paint();
    }

    function open(plate, title) {
      Object.assign(st, { plate, title, data: null, failed: false });
      period.reset();
      const dlg = dialog();
      paint();
      if (!dlg.open) dlg.showModal();
      load();
    }

    function paint() {
      const dlg = dialog();
      period.read();
      dlg.setAttribute('aria-label', tr('Отчёт по машине'));
      const top = dlg.scrollTop;
      dlg.innerHTML = html();
      dlg.scrollTop = top;
    }

    function html() {
      const d = st.data;
      const inv = d?.investor;
      return `<div class="sheet__body iv-report${st.loading && d ? ' fin--loading' : ''}">
        <div class="sheet__head"><div><p class="muted jr-small">📊 ${esc(tr('Отчёт по машине'))}</p><h2>${esc(d?.model || st.title)} <span class="car__plate">#${esc(d?.plate || st.plate)}</span></h2>
          ${inv ? `<p class="muted jr-small">📈 ${esc(tr('Инвестор: {name} · {n} % от аренды', { name: inv.name, n: inv.percent }))}</p>` : ''}</div>
          <button type="button" class="btn btn--small" data-iv-close aria-label="${esc(tr('Закрыть'))}">✕</button></div>
        ${period.html(esc, d?.period)}
        ${st.failed ? `<div class="empty">${esc(tr('Не удалось загрузить отчёт. Проверьте связь и попробуйте ещё раз.'))}</div>` : !d ? `<div class="empty">${esc(tr('Загружаем…'))}</div>` : body(d)}
      </div>`;
    }

    function body(d) {
      const inv = d.investor;
      const damageLeft = d.damage - (inv?.covered || 0);
      return `<div class="iv-tiles iv-tiles--3">
          ${tile(esc, tr('Аренда'), money(d.rent))}
          ${tile(esc, tr('Допы'), money(d.extras), '', d.logistic ? tr('после топлива и такси: {sum}', { sum: money(d.extrasNet) }) : '')}
          ${tile(esc, tr('Загрузка'), daysOf(d.rentedDays, d.period.days), '', `${d.utilization} %`)}
          ${tile(esc, tr('Все расходы'), money(d.costsTotal))}
          ${inv ? tile(esc, tr('Инвестору'), money(inv.net), inv.net < 0 ? 'bad' : '') : ''}
          ${tile(esc, tr('Наша прибыль'), money(d.profit), d.profit < 0 ? 'main-bad' : 'main')}
        </div>
        <section class="card iv-card"><h4>${esc(tr('Как посчитано'))}</h4>
          ${inv ? line(esc, tr('Наша доля от аренды {sum}', { sum: money(d.rent) }), money(d.rent - inv.share)) : line(esc, tr('Аренда'), money(d.rent))}
          ${line(esc, tr('Допы'), money(d.extras), { sub: d.extraParts.map((x) => `${x.label} ${money(x.thb)}`).join(', ') })}
          ${line(esc, tr('Топливо и такси'), minus(d.logistic), { cls: d.logistic ? 'bad' : 'muted' })}
          ${damageLeft ? line(esc, tr('Удержано с клиентов за повреждения'), money(damageLeft)) : ''}
          ${d.ours ? line(esc, tr('Наши расходы по машине'), minus(d.ours), { cls: 'bad' }) : ''}
          ${inv && d.profit !== d.rent - inv.share + d.extrasNet + damageLeft - d.ours ? line(esc, tr('Минус инвестора, который мы обнулили'), money(d.profit - (d.rent - inv.share + d.extrasNet + damageLeft - d.ours)), { cls: 'bad' }) : ''}
          ${line(esc, tr('Наша прибыль'), money(d.profit), { cls: `total iv-line--${tone(d.profit)}` })}
        </section>
        ${inv ? `<section class="card iv-card"><h4>📈 ${esc(tr('Инвестору'))}</h4>
          ${line(esc, tr('Доля от аренды'), money(inv.share))}
          ${line(esc, tr('Расходы инвестора'), minus(inv.costs), { cls: inv.costs ? 'bad' : 'muted', sub: inv.covered ? tr('ещё {sum} оплатил клиент', { sum: money(inv.covered) }) : '' })}
          ${line(esc, tr('Итого'), money(inv.net), { cls: `total iv-line--${tone(inv.net)}` })}</section>` : ''}
        <section class="card iv-card"><h4>${esc(tr('Аренды и доходы'))}</h4>${d.income.map(incomeLine).join('') || `<p class="muted jr-small">${esc(tr('За этот период доходов нет.'))}</p>`}</section>
        <section class="card iv-card"><h4>${esc(tr('Расходы'))}</h4>${d.costs.map((c) => costLines(c, inv)).join('') || `<p class="muted jr-small">${esc(tr('За этот период расходов нет.'))}</p>`}
          ${d.costs.length ? line(esc, tr('Все расходы'), money(d.costsTotal), { cls: 'total' }) : ''}</section>
        ${d.capital.length ? `<section class="card iv-card"><h4>${esc(tr('Не входит в прибыль'))}</h4>${d.capital.map((c) => costLines(c, null)).join('')}</section>` : ''}
        <p class="muted jr-small">${esc(tr('Деньги — в день, когда их получили или заплатили.'))}${d.firstDay ? ` ${esc(tr('Записи по машине есть с {date}.', { date: `${dm(d.firstDay)}.${d.firstDay.slice(0, 4)}` }))}` : ''}</p>`;
    }

    function incomeLine(g) {
      const parts = new Map();
      for (const x of g.items) {
        const name = x.type === 'rent' ? (x.label === 'refund' || x.thb < 0 ? tr('возврат за аренду') : x.label === 'prepaid' ? tr('предоплата') : tr('аренда')) : String(x.label).toLowerCase();
        parts.set(name, (parts.get(name) || 0) + x.thb);
      }
      const when = g.rental ? dates(g.from, g.to) : dm(g.from);
      return line(esc, when, money(g.total), { cls: g.total < 0 ? 'bad' : '', sub: [...parts].map(([n, s]) => `${n} ${money(s)}`).join(', ') });
    }

    function costLines(c, inv) {
      const who = c.payer === 'logistic' ? tr('из допов') : inv && c.payer === 'investor' ? tr('платит инвестор') : inv && c.payer === 'us' ? tr('платим мы') : '';
      const items = c.items.slice().sort((a, b) => b.day.localeCompare(a.day));
      return `<details class="iv-cat"${items.length <= 4 ? ' open' : ''}><summary><span>${esc(tr(c.label))}${who ? ` <small>${esc(who)}</small>` : ''}</span><b>${esc(money(c.thb))}</b></summary>
        <ul>${items.map((x) => `<li><span>${esc(`${dm(x.day)}.${x.day.slice(0, 4)}`)}${x.text ? ` · ${esc(x.text)}` : ''}${x.covered ? ` · ${esc(tr('{sum} оплатил клиент', { sum: money(x.covered) }))}` : ''}</span><b>${esc(money(x.thb))}</b></li>`).join('')}</ul></details>`;
    }

    return { open };
  }

  window.STAFF_INVESTOR = { create, finance, report };
})();
