/*
 * Блок «💰 Комиссия и выплаты» агента: плитки, сделки с «💸 Выплатить», история выплат.
 * Один и тот же в «Маркетинге» (окно источника) и в кабинете агента, когда его смотрит
 * админ или владелец. Сервер — GET /agent/money, POST /agent/payout/deal и /agent/payout/delete.
 * Выплата всегда привязана к сделке: идёт аренда — аванс, после возврата — начисленная комиссия.
 * Тексты — trRu('русский текст').
 */
(function () {
  'use strict';

  const fmt = new Intl.NumberFormat(window.STAFF_LOCALE || 'ru-RU', { maximumFractionDigits: 0 });
  const baht = (n) => `${fmt.format(Math.round(n || 0))} ฿`;
  const whenFmt = new Intl.DateTimeFormat(window.STAFF_LOCALE || 'ru-RU', { timeZone: 'Asia/Bangkok', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '—' : whenFmt.format(d); };
  const dd = (v) => (v ? `${v.slice(8, 10)}.${v.slice(5, 7)}` : '—');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const HOW_TEXT = () => ({ transfer: trRu('перевод'), till: trRu('наличные из кассы офиса'), owner: trRu('наличные владельца (из своих)'), cash: trRu('из наличных у агента') });
  const PAY_ERR = () => ({
    above_due: trRu('Больше, чем осталось выплатить по этой сделке.'), not_enough_cash: trRu('У агента на руках меньше наших батов, чем эта сумма.'),
    bad_amount: trRu('Впишите сумму.'), bad_how: trRu('Выберите, откуда деньги.'), read_only: trRu('Выплатить может финансист, владелец или админ.'),
    unknown_deal: trRu('Сделка изменилась — обновите окно.'), owner_or_admin_only: trRu('Удалить выплату может владелец или админ.')
  });
  const waLink = (phone) => {
    const d = String(phone || '').replace(/\D/g, '');
    return d ? `<a class="link" href="https://wa.me/${d}" target="_blank" rel="noopener">📱 +${esc(d)}</a>` : '';
  };
  const dealWhat = (x) => `${x.requestId ? `#${x.requestId} · ` : ''}${esc(x.model || '—')}${x.plates?.length ? ` ${esc(x.plates.join(', '))}` : ''} · ${dd(x.from)}${x.to ? `–${dd(x.to)}` : ''}`;
  function dealState(x) {
    if (x.state === 'going') return `<span class="mk-pst mk-pst--go">⏳ ${trRu('идёт')}</span>`;
    if (x.state === 'advance') return `<span class="mk-pst mk-pst--adv">💸 ${trRu('аванс')} ${baht(x.paid)}${x.due > 0 ? ` ${trRu('из')} ${baht(x.commission)}` : ''}</span>`;
    if (x.state === 'paid') return `<span class="mk-pst mk-pst--paid">💸 ${trRu('выплачено')}</span>`;
    if (x.state === 'part') return `<span class="mk-pst mk-pst--acc">✅ ${trRu('начислено')} · ${trRu('выплачено')} ${baht(x.paid)}</span>`;
    return `<span class="mk-pst mk-pst--acc">✅ ${trRu('начислено')}</span>`;
  }

  /** Фото чека: JPEG не больше 1600 точек по длинной стороне */
  async function photoData(file) {
    const src = await (window.createImageBitmap ? createImageBitmap(file) : new Promise((ok, fail) => {
      const img = new Image();
      img.onload = () => ok(img);
      img.onerror = fail;
      img.src = URL.createObjectURL(file);
    }));
    const w = src.width || src.naturalWidth;
    const h = src.height || src.naturalHeight;
    const scale = Math.min(1, 1600 / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const g = canvas.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(src, 0, 0, canvas.width, canvas.height);
    src.close?.();
    return canvas.toDataURL('image/jpeg', 0.85);
  }

  /**
   * opts: api(path, {body}) → Promise; refresh() — перерисовать место, где стоит блок;
   * changed(money) — данные агента поменялись (выплата / удаление); toFinance() — открыть «Финансы».
   */
  function create(opts) {
    const { api } = opts;
    // id — источник; money — ответ /agent/money; pay — ключ сделки с открытой формой; photo — фото чека
    let st = { id: null, money: null, failed: null, pay: null, msg: null, photo: null };

    async function open(id) {
      st = { id, money: null, failed: null, pay: null, msg: null, photo: null };
      return reload();
    }
    async function reload() {
      const id = st.id;
      if (!id) return;
      try {
        const money = await api(`/agent/money?sourceId=${id}`);
        if (st.id !== id) return;
        st.money = money;
        st.failed = null;
      } catch {
        if (st.id !== id) return;
        st.failed = trRu('Не удалось загрузить комиссию и выплаты.');
      }
      opts.refresh();
    }

    function payForm(m, x) {
      const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
      const hows = HOW_TEXT();
      const radios = ['transfer', 'till', 'owner', 'cash'].map((h) => {
        const off = h === 'cash' && m.cashThb <= 0;
        return `<label class="mk-pay__how"><input type="radio" name="how" value="${h}" data-am-payhow${h === 'transfer' ? ' checked' : ''}${off ? ' disabled' : ''}>
          <span>${esc(hows[h])}${h === 'cash' ? ` <span class="mk-dim">(${trRu('на руках')} ${baht(m.cashThb)})</span>` : ''}${h === 'owner' ? ` <span class="mk-dim">— ${trRu('касса не уменьшится')}</span>` : ''}</span></label>`;
      }).join('');
      return `<form class="mk-pay" data-am-pay="${esc(x.key)}" novalidate>
        <p class="mk-pay__what"><b>${x.kind === 'accrued' ? trRu('Выплата комиссии за') : trRu('Аванс по')}</b> ${dealWhat(x)}</p>
        <div class="mk-pay__row">
          <label class="field"><span>${trRu('Сумма, ฿')}</span><input name="amount" inputmode="numeric" value="${x.due}" required></label>
          <label class="field"><span>${trRu('Дата')}</span><input type="date" name="date" value="${today}" max="${today}" required></label>
        </div>
        <fieldset class="mk-pay__hows"><legend>${trRu('Откуда деньги')}</legend>${radios}</fieldset>
        <label class="field mk-pay__method"><span>${trRu('Перевод')}</span><select name="method"><option value="transfer">${trRu('на счёт')}</option><option value="card">${trRu('картой')}</option></select></label>
        <label class="field"><span>${trRu('Комментарий')}</span><input name="note" maxlength="300"></label>
        <label class="field"><span>${trRu('Фото чека (если есть)')}</span><input type="file" accept="image/*" data-am-payphoto>${st.photo ? `<span class="mk-dim">✓ ${trRu('фото выбрано')}</span>` : ''}</label>
        ${m.open ? `<p class="mk-tip">🕓 ${trRu('Открытый запрос агента на')} ${baht(m.open.amount)} ${trRu('закроется этой выплатой.')}</p>` : ''}
        ${m.tiles.debt > 0 ? `<p class="mk-tip">⚠ ${trRu('У агента долг')} ${baht(m.tiles.debt)} — ${trRu('выплатили авансом больше, чем начислилось. Можно выплатить меньше.')}</p>` : ''}
        ${st.msg ? `<p class="md-status is-${st.msg.kind === 'error' ? 'error' : 'ok'}" role="status">${esc(st.msg.text)}</p>` : ''}
        <div class="mk-pay__btns"><button type="submit" class="btn">💸 ${trRu('Выплатить')}</button><button type="button" class="btn btn--ghost" data-am-paycancel>${trRu('Отмена')}</button></div>
      </form>`;
    }

    /** Содержимое блока (без заголовка): host оборачивает в свою секцию */
    function body() {
      if (st.failed) return `<p class="md-status is-error">${esc(st.failed)}</p>`;
      const m = st.money;
      if (!m) return `<p class="mk-tip">${trRu('Загружаем…')}</p>`;
      const t = m.tiles;
      const tiles = [[trRu('Ещё ожидается'), t.expectedLeft ?? t.expected, trRu('Комиссия по броням и арендам, которые ещё идут, минус уже выплаченные авансы')], [trRu('Начислено'), t.accrued, trRu('Закончившиеся аренды, всего')],
        [trRu('Выплачено'), t.paid, trRu('Всё, что выплатили, с авансами. Нажмите, чтобы увидеть каждую выплату'), m.payouts.length > 0], [trRu('К выплате'), t.due, trRu('Начислено минус выплаченное')], [trRu('Долг'), t.debt, trRu('Выплатили авансом больше, чем начислилось')]];
      const people = m.agents.length ? `<p class="mk-agents">${m.agents.map((a) => `<span>${esc(a.name)} ${waLink(a.whatsapp) || `<span class="mk-dim">${trRu('телефон не указан в «Доступах»')}</span>`}</span>`).join('')}</p>` : '';
      const deals = m.deals.map((x) => `<li class="mk-pdeal${st.pay === x.key ? ' is-open' : ''}">
          <div class="mk-pdeal__head"><span class="mk-pdeal__what">${dealWhat(x)}</span>${dealState(x)}</div>
          <div class="mk-pdeal__sum"><span>${trRu('аренда')} ${baht(x.rent)}</span>${x.clientPaid !== null && x.clientPaid !== undefined ? `<span>${trRu('клиент заплатил')} ${baht(x.clientPaid)}</span>` : ''}
            <span>${trRu('комиссия')} <b>${baht(x.commission)}</b></span>${x.due > 0 ? `<span>${trRu('осталось')} <b>${baht(x.due)}</b></span>` : ''}
            ${m.canPay && x.due > 0 && st.pay !== x.key ? `<button type="button" class="btn btn--small" data-am-paydeal="${esc(x.key)}">💸 ${trRu('Выплатить')}</button>` : ''}</div>
          ${st.pay === x.key ? payForm(m, x) : ''}</li>`).join('');
      const hows = HOW_TEXT();
      const dealOf = new Map(m.deals.map((x) => [x.key, x]));
      const payouts = m.payouts.map((p) => `<li class="mk-ppay"><span>${dd(p.date)}</span><b>${baht(p.amount)}</b>
          <span>${p.advance ? `${trRu('аванс')} · ` : ''}${esc(hows[p.how] || p.method || '')}</span><span class="mk-dim">${[dealOf.has(p.key) ? dealWhat(dealOf.get(p.key)) : '', esc(p.note), esc(p.by), p.expenseId ? `${trRu('расход в «Финансах»')} №${p.expenseId}` : ''].filter(Boolean).join(' · ')}</span>
          ${m.canDelete ? `<button type="button" class="icon-btn icon-btn--plain" data-am-paydel="${p.id}" title="${trRu('Удалить ошибочную выплату')}" aria-label="${trRu('Удалить ошибочную выплату')}">✕</button>` : ''}</li>`).join('');
      const open = m.open ? `<div class="mk-popen">🕓 ${trRu('Агент запросил выплату')} <b>${baht(m.open.amount)}</b> (${when(m.open.createdAt)})${m.open.payoutTo ? ` · ${trRu('куда:')} ${esc(m.open.payoutTo)}` : ''}
          <button type="button" class="btn btn--small btn--ghost" data-am-tofinance>${trRu('Закрыть в «Финансах»')}</button>
          <span class="mk-dim">${trRu('или выплатите по сделке ниже — запрос закроется сам.')}</span></div>` : '';
      return `${people}
        <div class="mk-stiles mk-stiles--money">${tiles.map(([l, v, hint, list]) => (list ? `<button type="button" class="mk-stile" data-am-showpaid title="${esc(hint)}"><span>${l}</span><b>${esc(baht(v))} <span aria-hidden="true">▾</span></b></button>` : `<div class="mk-stile" title="${esc(hint)}"><span>${l}</span><b>${esc(baht(v))}</b></div>`)).join('')}</div>
        ${open}
        ${st.msg && !st.pay ? `<p class="md-status is-${st.msg.kind === 'error' ? 'error' : 'ok'}" role="status">${esc(st.msg.text)}</p>` : ''}
        ${deals ? `<ul class="mk-pdeals">${deals}</ul>` : `<p class="mk-tip">${trRu('Сделок с комиссией пока нет.')}</p>`}
        <h4 class="mk-label" data-am-paylist tabindex="-1">${trRu('Выплаты')}</h4>
        ${payouts ? `<ul class="mk-ppays">${payouts}</ul>` : `<p class="mk-tip">${trRu('Выплат пока не было.')}</p>`}`;
    }
    /** «Выплачено» нажали — показать список выплат и подсветить его */
    function showList(head) {
      if (!head) return;
      head.scrollIntoView({ block: 'center' });
      head.focus({ preventScroll: true });
      const list = head.nextElementSibling;
      list?.classList.remove('is-found');
      requestAnimationFrame(() => list?.classList.add('is-found'));
    }
    const title = () => trRu('💰 Комиссия и выплаты');
    const tip = () => trRu('Пока аренда идёт, выплата — аванс по этой сделке; после возврата техники — выплата начисленной комиссии. Расход «Комиссия агентам» сам попадает в «Финансы», агенту приходит сообщение.');

    /* --------------------------------------------------------- События */

    function onClick(el) {
      if (el.closest('a[href]')) return false;
      const payDeal = el.closest('[data-am-paydeal]');
      if (payDeal) { st.pay = payDeal.dataset.amPaydeal; st.msg = null; st.photo = null; opts.refresh(); return true; }
      if (el.closest('[data-am-paycancel]')) { st.pay = null; st.msg = null; st.photo = null; opts.refresh(); return true; }
      if (el.closest('[data-am-tofinance]')) { opts.toFinance(); return true; }
      const paid = el.closest('[data-am-showpaid]');
      if (paid) { showList(paid.parentElement.parentElement.querySelector('[data-am-paylist]')); return true; }
      const payDel = el.closest('[data-am-paydel]');
      if (payDel && st.money) { remove(Number(payDel.dataset.amPaydel)); return true; }
      return false;
    }
    function onChange(el) {
      if (el.matches?.('[data-am-payhow]')) { const m = el.form?.querySelector('.mk-pay__method'); if (m) m.hidden = el.value !== 'transfer'; return true; }
      if (el.matches?.('[data-am-payphoto]')) {
        const file = el.files?.[0];
        const id = st.id;
        if (file) {
          photoData(file).then((data) => { if (st.id === id) { st.photo = data; el.insertAdjacentHTML('afterend', `<span class="mk-dim">✓ ${trRu('фото выбрано')}</span>`); } })
            .catch(() => { if (st.id === id) { st.msg = { kind: 'error', text: trRu('Не получилось прочитать фото.') }; opts.refresh(); } });
        }
        return true;
      }
      return false;
    }
    /** Форма «💸 Выплатить»: true — наша (host не обрабатывает) */
    function onSubmit(form) {
      if (!form.matches?.('[data-am-pay]')) return false;
      submit(form);
      return true;
    }

    async function submit(form) {
      const m = st.money;
      if (!m) return;
      const id = st.id;
      const f = new FormData(form);
      const btn = form.querySelector('[type="submit"]');
      if (btn) btn.disabled = true;
      const amount = String(f.get('amount') || '').replace(/[\s,]/g, '');
      try {
        const money = await api('/agent/payout/deal', { body: {
          sourceId: m.source.id, key: form.dataset.amPay, amount, how: String(f.get('how') || ''), method: f.get('method'), date: f.get('date'), note: f.get('note'),
          ...(st.photo ? { photo: st.photo } : {})
        } });
        if (st.id !== id) return;
        st.money = money;
        st.pay = null;
        st.photo = null;
        st.msg = { kind: 'ok', text: `${trRu('Выплачено')} ${baht(Number(amount) || 0)}. ${trRu('Расход записан в «Финансы», агенту ушло сообщение.')}` };
        opts.changed?.(money);
      } catch (err) {
        if (st.id !== id) return;
        st.msg = { kind: 'error', text: PAY_ERR()[err.code] || trRu('Не получилось. Попробуйте ещё раз.') };
        if (btn) btn.disabled = false;
      }
      opts.refresh();
    }
    async function remove(payoutId) {
      const p = st.money.payouts.find((x) => x.id === payoutId);
      if (!p || !window.confirm(`${trRu('Удалить выплату')} ${baht(p.amount)} (${dd(p.date)})?${p.withExpense ? ` ${trRu('Её расход в «Финансах» тоже удалится.')}` : ''}`)) return;
      try {
        await api('/agent/payout/delete', { body: { id: payoutId } });
        st.msg = { kind: 'ok', text: trRu('Выплата удалена.') };
        await reload();
        if (st.money) opts.changed?.(st.money);
      } catch (err) {
        st.msg = { kind: 'error', text: PAY_ERR()[err.code] || trRu('Не получилось. Попробуйте ещё раз.') };
        opts.refresh();
      }
    }

    return {
      open, reload, body, title, tip, onClick, onChange, onSubmit,
      id: () => st.id,
      /** Открыта форма выплаты — фоновое обновление её не трогает */
      busy: () => Boolean(st.pay)
    };
  }

  window.JR_AGENT_MONEY = { create };
})();
