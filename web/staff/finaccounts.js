/*
 * «Финансы» → «🏦 Счета» (сервер — server/src/accounts.js): Алексей USDT, рубли, баты и счёт компании.
 * Владелец и админ: остаток в валюте и в батах, приход и расход за месяц, запись одной фразой или формой,
 * остатки на дату, вопрос Алексею в Telegram, переводы без получателя. Бухгалтер — только приходы, без правки.
 * Набранное хранится в st.draft: экран перерисовывается сам. Тексты — trRu (словари tr.<язык>.js).
 */
(function () {
  'use strict';

  const SIGN = { THB: '฿', RUB: '₽', USDT: 'USDT' };
  const TYPES = [['to_cash', '💵', 'В кассу'], ['expense', '🧾', 'На компанию'], ['personal', '👤', 'Себе'], ['exchange', '🔁', 'Обмен']];

  function create(ctx) {
    const { api, esc, t } = ctx;
    const tr = (s, p) => window.trRu(s, p);
    const NAMES = { alexey_usdt: tr('Алексей USDT'), alexey_rub: tr('Алексей рубли'), alexey_thb: tr('Алексей баты'), company: tr('Счёт компании') };
    const KIND = { in: tr('Приход'), refund: tr('Возврат залога'), to_cash: tr('В кассу'), expense: tr('На компанию'), personal: tr('Себе'), exchange: tr('Обмен') };
    const WHAT = { issue: tr('выдача'), booking: tr('бронь'), extension: tr('продление'), changed: tr('замена'), payment: tr('оплата'), return: tr('возврат'), pickup_task: tr('возврат') };
    const ERR = {
      phrase_unknown: 'Не понял фразу. Пример: «передал в кассу 20 000 бат».',
      phrase_no_sum: 'Не вижу сумму. Пример: «взял себе 200 usdt».',
      phrase_no_second: 'Для обмена нужны обе суммы: «обменял 500 usdt на 16 900 бат».',
      phrase_same_account: 'Счёт тот же самый. Напишите, на какой счёт перевели.',
      bad_amount: 'Впишите сумму числом.', bad_to_amount: 'Впишите, сколько получили.', bad_to_account: 'Выберите другой счёт, куда пришли деньги.',
      bad_date: 'Дата не подходит: не позже сегодня и не старше 100 дней.', unknown_plate: 'Машины с таким номером нет в парке.', bad_category: 'Эту статью записывают в «＋ Операция».',
      car_required: 'Налог или страховка: впишите номер машины или выберите отметку.'
    };
    const st = { month: 'this', data: null, failed: false, loading: false, seq: 0, open: null, list: null, all: {}, msg: null, busy: false, draft: {} };

    const locale = () => window.STAFF_LOCALE || 'ru-RU';
    const fmt = new Intl.NumberFormat(locale(), { maximumFractionDigits: 2 });
    const fmt0 = new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 });
    const money = (n, cur) => `${(cur === 'THB' ? fmt0 : fmt).format(cur === 'THB' ? Math.round(n) : n)} ${SIGN[cur] || cur}`;
    const thb = (n) => `${fmt0.format(Math.round(n || 0))} ฿`;
    const ddmm = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '—');
    const bkk = (iso) => (iso ? new Date(Date.parse(iso) + 7 * 3600000).toISOString().slice(0, 10) : null);
    const signed = (n, cur) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${money(Math.abs(n), cur)}`;
    const todayIso = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);

    function range() {
      const today = todayIso();
      if (st.month === 'this') return { from: `${today.slice(0, 7)}-01`, to: today };
      const end = new Date(Date.parse(`${today.slice(0, 7)}-01T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
      return { from: `${end.slice(0, 7)}-01`, to: end };
    }

    async function load() {
      const seq = ++st.seq;
      st.loading = true;
      const r = range();
      try {
        const data = await api(`/finance/accounts?from=${r.from}&to=${r.to}`);
        if (seq !== st.seq) return;
        st.data = data;
        st.failed = false;
      } catch {
        if (seq !== st.seq) return;
        st.failed = true;
      }
      st.loading = false;
      ctx.rerender();
    }

    /** Любая правка: ответ сервера — новый вид экрана; баланс компании перечитываем */
    async function send(body, done) {
      if (st.busy) return;
      st.busy = true;
      st.msg = null;
      ctx.rerender();
      try {
        const r = await api('/finance/accounts', { body: { ...body, ...range() } });
        st.data = r.view;
        st.msg = { ok: true, text: done(r) };
        ctx.onSaved?.();
      } catch (err) {
        if (err.code === 'car_required') st.carAsk = true;
        st.msg = { ok: false, text: ERR[err.code] ? tr(ERR[err.code]) : tr('Не удалось сохранить.') };
      }
      st.busy = false;
      ctx.rerender();
    }

    /* ------------------------------------------------ части экрана */

    const plates = (xs) => (xs || []).map((p) => (ctx.can?.('journal.view')
      ? `<button type="button" class="link" data-problem="journal" data-q="${esc(p)}"><span class="plate">#${esc(p)}</span></button>` : `<span class="plate">#${esc(p)}</span>`)).join(' ');
    const options = (list, value, first = '') => `${first ? `<option value="">${esc(first)}</option>` : ''}${list.map(([k, label]) => `<option value="${k}"${k === value ? ' selected' : ''}>${esc(label)}</option>`).join('')}`;
    const accounts = () => Object.entries(NAMES);
    const curOf = (key) => (st.data.accounts.find((a) => a.key === key) || {}).cur || 'THB';

    function tile(a) {
      const boss = st.data.boss;
      const inLine = `<div class="muted jr-small">↘ ${tr('пришло')} ${esc(money(a.in.amount, a.cur))}${a.cur !== 'THB' && a.in.thb ? ` (${esc(thb(a.in.thb))})` : ''}</div>`;
      if (!boss) return `<div class="stat fin-tile"><div class="stat__label">${esc(NAMES[a.key])}</div><div class="stat__value">${esc(money(a.in.amount, a.cur))}</div><div class="muted jr-small">${a.in.n ? `${tr('приходов')}: ${a.in.n}${a.cur !== 'THB' ? ` · ${esc(thb(a.in.thb))}` : ''}` : tr('приходов не было')}</div></div>`;
      const has = a.balance !== null && a.balance !== undefined;
      const check = !a.check ? '' : `<div class="muted jr-small">✓ ${tr('сверено')} ${esc(ddmm(a.check.day))}: ${esc(money(a.check.amount, a.cur))}${a.diff ? ` · <span class="fin-less">${tr('разница')} ${esc(signed(a.diff, a.cur))}</span>` : ''}</div>`;
      return `<div class="stat fin-tile${has && a.balance < 0 ? ' fin-tile--bad' : ''}">
        <div class="stat__label">${esc(NAMES[a.key])}</div>
        <div class="stat__value">${has ? esc(money(a.balance, a.cur)) : `<span class="fin-acc__none">${tr('остаток не задан')}</span>`}</div>
        ${has && a.cur !== 'THB' ? `<div class="muted jr-small">≈ ${esc(thb(a.thb))}</div>` : ''}${inLine}
        <div class="muted jr-small">↗ ${tr('ушло')} ${esc(money(a.out.amount, a.cur))}</div>${check}</div>`;
    }

    const val = (k, d = '') => esc(String(st.draft[k] ?? d));

    function phraseForm() {
      return `<form class="fin-acc__phrase" data-acc-form="phrase">
        <input name="text" class="search" autocomplete="off" maxlength="300" value="${val('text')}" placeholder="${tr('передал в кассу 20 000 бат')}" aria-label="${tr('Движение одной фразой')}">
        <button type="submit" class="btn btn--primary"${st.busy ? ' disabled' : ''}>${tr('Записать')}</button></form>
        <p class="muted jr-small">${tr('Примеры: «потратил на компанию 3 000 бат запчасти #5813», «взял себе 200 usdt», «обменял 500 usdt на 16 900 бат». Алексей может писать так же боту портала в Telegram.')}</p>`;
    }

    function moveForm() {
      const type = st.draft.type || 'to_cash';
      const from = st.draft.account || 'alexey_thb';
      const to = st.draft.toAccount || (from === 'alexey_thb' ? 'company' : 'alexey_thb');
      const cur = curOf(from);
      const toCur = curOf(to);
      // Налог и страховка — за конкретную машину: номер или отметка
      const needCar = ['tax', 'insurance'].includes(st.draft.category) || st.carAsk;
      const chips = TYPES.map(([k, icon, label]) => `<button type="button" class="chip" data-acc-type="${k}" aria-pressed="${type === k}">${icon} ${esc(tr(label))}</button>`).join('');
      const field = (label, input) => `<label class="field"><span>${label}</span>${input}</label>`;
      return `<form class="fin-acc__form" data-acc-form="move"><div class="chips">${chips}</div>
        <div class="fin-acc__fields">
          ${field(tr('Со счёта'), `<select name="account" class="search">${options(accounts(), from)}</select>`)}
          ${field(`${tr('Сумма')}, ${SIGN[cur]}`, `<input name="amount" class="search" inputmode="decimal" autocomplete="off" value="${val('amount')}">`)}
          ${type === 'exchange' ? `${field(tr('На счёт'), `<select name="toAccount" class="search">${options(accounts().filter(([k]) => k !== from), to)}</select>`)}
            ${field(`${tr('Получили')}, ${SIGN[toCur]}`, `<input name="toAmount" class="search" inputmode="decimal" autocomplete="off" value="${val('toAmount')}">`)}` : ''}
          ${type === 'to_cash' && cur !== 'THB' ? field(`${tr('Касса получила')}, ฿`, `<input name="toAmount" class="search" inputmode="decimal" autocomplete="off" value="${val('toAmount')}">`) : ''}
          ${type === 'expense' ? `${field(tr('Статья'), `<select name="category" class="search">${options(st.data.categories.map((c) => [c, t(`op.cat.${c}`)]), st.draft.category || '', tr('по тексту заметки'))}</select>`)}
            ${field(`${tr('Номер машины')}${needCar ? ' *' : ''}`, `<input name="plate" class="search" inputmode="numeric" autocomplete="off" value="${val('plate')}">`)}
            ${needCar ? field(t('op.car.orMark'), `<select name="noCar" class="search">${options(['private', 'company'].map((k) => [k, t(`op.car.${k}`)]), st.draft.noCar || '', '—')}</select>`) : ''}` : ''}
          ${field(tr('День'), `<input name="day" type="date" class="search" max="${todayIso()}" value="${val('day', todayIso())}">`)}
          ${field(tr('Заметка'), `<input name="note" class="search" maxlength="300" autocomplete="off" value="${val('note')}">`)}
        </div>
        <div class="fin-acc__acts"><button type="submit" class="btn btn--primary"${st.busy ? ' disabled' : ''}>${tr('Записать')}</button><button type="button" class="btn" data-acc-open="">${tr('Отмена')}</button></div></form>`;
    }

    function checkForm() {
      return `<form class="fin-acc__form" data-acc-form="check">
        <p class="muted jr-small">${tr('Сколько на счетах на самом деле. Можно заполнить не все. Портал покажет разницу с расчётом и дальше считает от этой суммы.')}</p>
        <div class="fin-acc__fields">
          <label class="field"><span>${tr('На конец дня')}</span><input name="checkDay" type="date" class="search" max="${todayIso()}" value="${val('checkDay', todayIso())}"></label>
          ${st.data.accounts.map((a) => `<label class="field"><span>${esc(NAMES[a.key])}${a.cur === 'USDT' ? '' : `, ${SIGN[a.cur]}`}</span><input name="v_${a.key}" class="search" inputmode="decimal" autocomplete="off" value="${val(`v_${a.key}`)}"></label>`).join('')}
        </div>
        <div class="fin-acc__acts"><button type="submit" class="btn btn--primary"${st.busy ? ' disabled' : ''}>${tr('Сохранить остатки')}</button><button type="button" class="btn" data-acc-open="">${tr('Отмена')}</button></div></form>`;
    }

    function askLine() {
      const a = st.data.ask;
      const why = a.error === 'chat_closed' ? tr('Telegram не доставил вопрос: Алексею нужно один раз написать боту портала.')
        : a.error === 'no_telegram' || !a.telegram ? tr('У владельца не указан Telegram в «Доступах»: вопрос отправить некуда.')
          : a.error ? tr('Последний вопрос не отправился.') : '';
      const state = a.at ? (a.answeredAt ? tr('Спросили {d}, ответ получен.', { d: ddmm(bkk(a.at)) }) : tr('Спросили {d}, ответа ещё нет.', { d: ddmm(bkk(a.at)) })) : tr('Портал сам спрашивает остатки в Telegram по понедельникам.');
      return `<p class="muted jr-small">${esc(state)}${why ? ` <span class="fin-less">⚠ ${esc(why)}</span>` : ''}</p>`;
    }

    function incomeRow(r) {
      const boss = st.data.boss;
      const parts = [KIND.in, WHAT[r.what] || ''].filter(Boolean).join(', ');
      const sum = `${esc(money(r.amount, r.cur))}${r.cur !== 'THB' ? ` <span class="muted jr-small">${esc(thb(r.thb))}</span>` : ''}`;
      const now = r.other ? 'other' : r.account || '';
      const pick = boss ? `<select class="search fin-acc__pick" data-acc-mark="${esc(r.id)}" data-cur="${esc(r.cur)}" aria-label="${tr('Кому перевели')}">${now ? '' : `<option value="">${tr('Кому перевели?')}</option>`}${options([...accounts(), ['other', tr('Другой человек')]], now)}${r.marked ? `<option value="reset">${tr('Как в отчёте')}</option>` : ''}</select>`
        : `<span class="muted jr-small">${esc(now && now !== 'other' ? NAMES[now] : now ? tr('Другой человек') : tr('не указано'))}</span>`;
      return `<li><span>${esc(ddmm(r.day))} · ${r.plates?.length ? plates(r.plates) : tr('без машины')} <span class="muted jr-small">${esc(parts)}${r.who ? ` · ${esc(r.who)}` : ''}${r.note ? ` · «${esc(r.note)}»` : ''}${r.auto ? ` · ${tr('счёт определён по прошлым ответам')}` : ''}</span></span><span class="fin-acc__right"><b>${sum}</b>${pick}</span></li>`;
    }

    function moveRow(r) {
      const where = r.to ? `${NAMES[r.account]} → ${NAMES[r.to]}` : NAMES[r.account];
      // Обмен: сколько получили; валюта в кассу: сколько бат приняла касса
      const got = r.toAmount && !(r.toAmount === Math.abs(r.amount) && curOf(r.to) === r.cur) ? ` → ${esc(money(r.toAmount, curOf(r.to)))}` : '';
      const cat = r.category ? t(`op.cat.${r.category}`) : '';
      return `<li><span>${esc(ddmm(r.day))} · ${esc(KIND[r.kind] || r.kind)}${cat ? `: ${esc(cat)}` : ''} ${r.plates?.length ? plates(r.plates) : ''} <span class="muted jr-small">${esc(where)}${r.note ? ` · ${esc(r.note)}` : ''}${r.by ? ` · ${esc(r.by)}` : ''}</span></span>
        <span class="fin-acc__right"><b class="${r.amount < 0 ? 'fin-less' : ''}">${esc(signed(r.amount, r.cur))}</b>${got}${r.manual ? `<button type="button" class="link jr-small" data-acc-undo="${esc(r.id)}">${tr('Отменить')}</button>` : ''}</span></li>`;
    }

    function block(key, title, list, row, { hint = '', open = false } = {}) {
      if (!list.length) return '';
      const LIMIT = 12;
      const shown = st.all[key] ? list : list.slice(0, LIMIT);
      const isOpen = st.list ? st.list[key] ?? open : open;
      return `<details class="fin-acc__list" data-acc-list="${key}"${isOpen ? ' open' : ''}><summary><b>${title}</b> · ${list.length}</summary>
        ${hint ? `<p class="muted jr-small">${hint}</p>` : ''}<ul class="fin-bal__list">${shown.map(row).join('')}</ul>
        ${list.length > shown.length ? `<button type="button" class="btn btn--small" data-acc-all="${key}">${tr('Показать все')} (${list.length})</button>` : ''}</details>`;
    }

    /** Экран обновился, пока человек печатал: курсор — в то же поле */
    function keepFocus() {
      const el = document.activeElement;
      const form = el?.closest?.('[data-acc-form]');
      if (!form || !el.name) return;
      const sel = `[data-acc-form="${form.dataset.accForm}"] [name="${el.name}"]`;
      const pos = el.selectionStart;
      requestAnimationFrame(() => {
        const box = document.querySelector(sel);
        if (!box || box === document.activeElement) return;
        box.focus();
        try { box.setSelectionRange(pos, pos); } catch { /* дата или список */ }
      });
    }

    function render() {
      keepFocus();
      const chips = [['this', tr('Этот месяц')], ['prev', tr('Прошлый месяц')]].map(([id, label]) => `<button type="button" class="chip" data-acc-month="${id}" aria-pressed="${st.month === id}">${esc(label)}</button>`).join('');
      const d = st.data;
      const title = d && !d.boss ? tr('Переводы на счета') : tr('Счета');
      const head = `<div class="fin-bal__head"><h2>🏦 ${title}</h2><div class="chips">${chips}</div></div>`;
      const wrap = (body) => `<section class="fin-bal fin-acc${st.loading || st.busy ? ' fin--loading' : ''}" id="fin-accounts">${head}${body}</section>`;
      if (st.failed && !d) return wrap(`<div class="empty">${tr('Не удалось загрузить счета.')}</div>`);
      if (!d) return wrap(`<div class="empty">${tr('Загружаем…')}</div>`);
      const msg = st.msg ? `<p class="jr-small ${st.msg.ok ? 'fin-ok' : 'fin-less'}" role="status">${st.msg.ok ? '✅' : '⚠'} ${esc(st.msg.text)}</p>` : '';
      const tiles = `<div class="stats fin-tiles fin-acc__tiles">${d.accounts.map(tile).join('')}</div>`;
      const lists = `${block('unknown', `❓ ${tr('Кому перевели — не указано')}`, d.unknown, incomeRow, { open: true, hint: d.boss ? tr('Выберите счёт. За последние 7 дней Аналитик сам спрашивает автора отчёта в группе.') : '' })}
        ${block('income', `↘ ${tr('Приходы на счета')}`, d.income, incomeRow)}
        ${d.boss ? block('moves', `↗ ${tr('Расходы, обмен и передачи')}`, d.moves, moveRow, { open: true }) : ''}
        ${block('other', tr('Получил другой человек'), d.other, incomeRow)}`;
      if (!d.boss) return wrap(`<p class="muted jr-small">${tr('Переводы клиентов мимо кассы, из отчётов группы. Только для просмотра.')}</p>${tiles}${lists}`);
      const acts = `<div class="fin-acc__acts"><button type="button" class="btn btn--small" data-acc-open="move" aria-expanded="${st.open === 'move'}">＋ ${tr('Движение')}</button>
        <button type="button" class="btn btn--small" data-acc-open="check" aria-expanded="${st.open === 'check'}">⚖ ${tr('Внести остатки')}</button>
        <button type="button" class="btn btn--small" data-acc-ask${st.busy || !d.ask.telegram ? ' disabled' : ''}>💬 ${tr('Спросить Алексея')}</button></div>`;
      return wrap(`<p class="muted jr-small">${tr('Приходы записываются сами из отчётов группы. Передача в кассу и обмен — не выручка и не расход.')}</p>${tiles}${phraseForm()}${acts}${askLine()}${msg}
        ${st.open === 'move' ? moveForm() : st.open === 'check' ? checkForm() : ''}${lists}`);
    }

    /* ------------------------------------------------ действия */

    const number = (v) => { const s = String(v ?? '').replace(/[\s\u00a0]/g, ''); return Number(/^-?\d{1,3}([.,]\d{3})+$/.test(s) ? s.replace(/[.,]/g, '') : s.replace(',', '.')); };

    function onClick(event) {
      const el = event.target;
      if (!el.closest('#fin-accounts')) return false;
      const month = el.closest('[data-acc-month]');
      if (month) { st.month = month.dataset.accMonth; st.msg = null; load(); ctx.rerender(); return true; }
      const open = el.closest('[data-acc-open]');
      if (open) { st.open = open.dataset.accOpen && st.open !== open.dataset.accOpen ? open.dataset.accOpen : null; st.msg = null; ctx.rerender(); return true; }
      const type = el.closest('[data-acc-type]');
      if (type) { st.draft.type = type.dataset.accType; ctx.rerender(); return true; }
      const all = el.closest('[data-acc-all]');
      if (all) { st.all[all.dataset.accAll] = true; ctx.rerender(); return true; }
      const undo = el.closest('[data-acc-undo]');
      if (undo) { if (window.confirm(tr('Отменить эту запись?'))) send({ do: 'undo', id: undo.dataset.accUndo }, () => tr('Запись отменена.')); return true; }
      if (el.closest('[data-acc-ask]')) {
        send({ do: 'ask' }, (r) => (r.ask.sent ? tr('Вопрос отправлен в Telegram.') : tr('Вопрос не отправлен.')));
        return true;
      }
      const sum = el.closest('[data-acc-list] > summary');
      if (sum) { const box = sum.parentElement; st.list = { ...st.list, [box.dataset.accList]: !box.open }; return true; }
      return false;
    }

    function onInput(event) {
      const el = event.target;
      if (!el.closest?.('[data-acc-form]') || !el.name) return false;
      st.draft[el.name] = el.value;
      return true;
    }

    function onChange(event) {
      const el = event.target;
      const mark = el.closest?.('[data-acc-mark]');
      if (mark) {
        if (mark.value) send({ do: 'mark', key: mark.dataset.accMark, currency: mark.dataset.cur, account: mark.value === 'reset' ? null : mark.value }, () => tr('Счёт сохранён.'));
        return true;
      }
      if (!onInput(event)) return false;
      // От счёта зависят валюта и поля формы
      if (el.name === 'account' || el.name === 'toAccount' || el.name === 'category') {
        if (el.name === 'account' && st.draft.toAccount === el.value) delete st.draft.toAccount;
        ctx.rerender();
      }
      return true;
    }

    const clear = (...keys) => { for (const k of keys) delete st.draft[k]; };

    function onSubmit(event) {
      const form = event.target.closest?.('[data-acc-form]');
      if (!form) return false;
      event.preventDefault();
      const f = Object.fromEntries(new FormData(form));
      Object.assign(st.draft, f);
      if (form.dataset.accForm === 'phrase') {
        if (f.text.trim()) send({ do: 'phrase', text: f.text }, (r) => { clear('text'); return doneText(r.move); });
        return true;
      }
      if (form.dataset.accForm === 'move') {
        send({ do: 'move', type: st.draft.type || 'to_cash', account: f.account, amount: number(f.amount), toAccount: f.toAccount || null, toAmount: f.toAmount ? number(f.toAmount) : null,
          category: f.category || null, plate: f.plate || null, noCar: f.noCar || null, day: f.day || null, note: f.note || null }, (r) => { clear('amount', 'toAmount', 'note', 'plate', 'category', 'noCar'); st.carAsk = false; st.open = null; return doneText(r.move); });
        return true;
      }
      const values = Object.fromEntries(Object.entries(f).filter(([k, v]) => k.startsWith('v_') && v.trim()).map(([k, v]) => [k.slice(2), number(v)]));
      if (!Object.keys(values).length || Object.values(values).some((v) => !Number.isFinite(v))) { st.msg = { ok: false, text: tr(ERR.bad_amount) }; ctx.rerender(); return true; }
      send({ do: 'check', day: f.checkDay || null, values }, (r) => {
        clear(...Object.keys(f).filter((k) => k.startsWith('v_')));
        st.open = null;
        const off = r.checks.filter((c) => c.diff);
        return off.length ? `${tr('Остатки сохранены. Разница с расчётом')}: ${off.map((c) => `${NAMES[c.key]} ${signed(c.diff, c.cur)}`).join(', ')}.` : tr('Остатки сохранены.');
      });
      return true;
    }

    const doneText = (m) => `${KIND[m.type]}: ${money(m.amount, m.cur)}${m.toAccount ? ` → ${money(m.toAmount, curOf(m.toAccount))}, ${NAMES[m.toAccount]}` : ''}${m.plate ? `, #${m.plate}` : ''}. ${tr('Со счёта')}: ${NAMES[m.account]}.`;

    return { load, render, onClick, onInput, onChange, onSubmit };
  }

  window.STAFF_FIN_ACCOUNTS = { create };
})();
