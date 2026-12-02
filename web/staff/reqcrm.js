/*
 * Заявка как сделка (вкладка «Заявки»): этапы, что сделано по сделке, кнопки и доска.
 *   Этапы: Новая → В работе → Бронь → Подтверждена → В аренде → Завершена; Отказ — отдельно.
 *   Кнопки: забронировать этот авто / другой авто (форма брони «＋ Операция» с данными
 *   заявки), подтвердить бронь клиенту (текст видно и можно поправить — отправка только
 *   после «Отправить»), выдать (договор с данными брони), отказ с причиной.
 *   Доска: столбцы по этапам; на компьютере карточку можно перетащить (с подтверждением).
 * Этап считает сервер по тому, что сделано (бронь, выдача, возврат), — requestDeals.js.
 */
(function () {
  'use strict';

  const STAGES = ['new', 'work', 'booked', 'confirmed', 'rent', 'done', 'lost'];
  const FLOW = ['new', 'work', 'booked', 'confirmed', 'rent', 'done'];
  const LOST = ['expensive', 'no_vehicle', 'no_answer', 'changed_mind', 'other'];
  const OLD_MS = 14 * 86400000;
  const CH = { whatsapp: '🟢', telegram: '✈️', site: '🌐', agent: '🤝' };

  function create(ctx) {
    const { api, t, esc } = ctx;
    const st = { mode: null, id: null, stage: null, preview: null, options: null, msg: null, busy: false, drag: null, showOld: false };
    const reqById = (id) => ctx.requests().find((r) => r.id === Number(id)) || null;
    const dm = (iso) => (iso ? ctx.shortDate(iso) : '—');
    const stageName = (s) => t(`rq.stage.${s}`);

    /* ---------------------------------------------------- В карточке */

    function stagePill(r) {
      return `<span class="pill rq-pill rq-pill--${r.stage}">${esc(stageName(r.stage))}</span>`;
    }

    /** Полоска этапов: пройденные — цветом; отказ — красной меткой */
    function pipeline(r) {
      if (r.kind === 'question') return '';
      const i = FLOW.indexOf(r.stage);
      const steps = FLOW.map((s, k) => `<span class="rqp__s${i >= k ? ' is-done' : ''}${i === k ? ' is-now' : ''}" title="${esc(stageName(s))}"></span>`).join('');
      return `<div class="rqp${r.stage === 'lost' ? ' rqp--lost' : ''}" aria-label="${esc(stageName(r.stage))}">${steps}</div>`;
    }

    /** Что сделано по сделке: бронь, подтверждение, договор, отказ */
    function dealBlock(r) {
      const d = r.deal || {};
      const lines = [];
      const b = d.booking;
      if (b && b.state !== 'cancelled') {
        const money = [b.total ? ctx.money(b.total) : null, b.prepaid ? t('rq.prepaid', { sum: ctx.money(b.prepaid) }) : null].filter(Boolean).join(' · ');
        lines.push(`🚗 <b>${esc(b.vehicle || '—')}</b>${b.plate ? ` (${esc(b.plate)})` : ''} · ${esc(dm(b.from))}–${esc(dm(b.to))}${money ? ` · ${esc(money)}` : ''}`);
      } else if (b?.state === 'cancelled') lines.push(`<span class="muted">🚫 ${esc(t('rq.bookingCancelled', { vehicle: b.vehicle || '' }))}</span>`);
      if (d.confirmed) lines.push(`✅ ${esc(t('rq.confirmedBy', { time: ctx.dateTime(d.confirmed.at), name: d.confirmed.by || '—' }))}`);
      if (d.contract) lines.push(`📄 <button type="button" class="link" data-rq-contract="${d.contract.id}">${esc(t('rq.contract', { number: d.contract.number }))}</button>${d.issue?.kind === 'rent' ? ` · ${esc(t(d.issue.active ? 'rq.issued' : 'rq.returned'))}` : ''}`);
      if (d.lost) lines.push(`✖ ${esc(t('rq.lostLine', { reason: t(`rq.lost.${d.lost.reason}`) }))}${d.lost.note ? ` — ${esc(d.lost.note)}` : ''}`);
      if (d.manual && r.stage !== 'lost') lines.push(`<span class="muted">${esc(t('rq.manualBy', { name: d.manualBy || '—' }))}</span>`);
      return lines.length ? `<div class="rq-deal">${lines.map((l) => `<div>${l}</div>`).join('')}</div>` : '';
    }

    /** Кнопки сделки — по этапу и правам (сервер решил, что можно) */
    function buttons(r) {
      const a = r.actions || {};
      const out = [];
      const model = String(r.model || '').replace(/\s*\(.*$/, '').trim();
      if (a.book && model && r.dateFrom) out.push(`<button type="button" class="btn btn--small btn--primary" data-rq-book="${r.id}">🚗 ${esc(t('rq.bookThis', { model }))}</button>`);
      if (a.book) out.push(`<button type="button" class="btn btn--small" data-rq-book-other="${r.id}">🔁 ${esc(t(model ? 'rq.bookOther' : 'rq.bookPick'))}</button>`);
      if (a.confirm) out.push(`<button type="button" class="btn btn--small btn--primary" data-rq-confirm="${r.id}">✅ ${esc(t(r.deal?.confirmed ? 'rq.confirmAgain' : 'rq.confirm'))}</button>`);
      if (a.issue && (r.deal?.booking?.state === 'active' || ['work', 'booked', 'confirmed'].includes(r.stage))) out.push(`<button type="button" class="btn btn--small" data-rq-issue="${r.id}">🔑 ${esc(t('rq.issue'))}</button>`);
      if (a.lose) out.push(`<button type="button" class="btn btn--small btn--danger-text" data-rq-lose="${r.id}">✖ ${esc(t('rq.lose'))}</button>`);
      if (a.reopen) out.push(`<button type="button" class="btn btn--small" data-rq-reopen="${r.id}">↩ ${esc(t('rq.reopen'))}</button>`);
      return out.length ? `<div class="req__actions rq-actions">${out.join('')}</div>` : '';
    }

    /** Всё сделочное в карточку заявки (между данными заявки и «взять / комментарий») */
    const cardBlock = (r) => `${pipeline(r)}${dealBlock(r)}${buttons(r)}`;

    /* ---------------------------------------------------------- Доска */

    function card(r) {
      const what = r.kind === 'question' ? `💬 ${t('req.questionLine')}` : [r.deal?.booking?.vehicle || String(r.model || '').replace(/\s*\(.*$/, ''), r.dateFrom ? `${dm(r.deal?.booking?.from || r.dateFrom)}–${dm(r.deal?.booking?.to || r.dateTo)}` : ''].filter(Boolean).join(' · ');
      const waitMin = r.stage === 'new' ? Math.floor((Date.now() - Date.parse(r.createdAt)) / 60000) : null;
      const wait = waitMin === null ? '' : waitMin >= 60 ? t('rq.hours', { n: Math.floor(waitMin / 60) }) : t('rq.minutes', { n: waitMin });
      return `<article class="rqc rqc--${r.stage}${r.mine ? ' rqc--mine' : ''}" data-rq-card="${r.id}"${r.actions?.move ? ' draggable="true"' : ''} tabindex="0">
          <div class="rqc__top"><b>#${r.id}</b> ${CH[r.channel] || ''}${r.stage === 'new' ? ` <span class="rqc__wait">⏱ ${esc(wait)}</span>` : ''}</div>
          <div class="rqc__who">${esc(r.clientName || '—')}</div>
          ${what ? `<div class="rqc__what">${esc(what)}</div>` : ''}
          ${r.takenBy ? `<div class="rqc__by muted">👤 ${esc(r.takenBy)}</div>` : ''}
          ${r.deal?.lost ? `<div class="rqc__by muted">✖ ${esc(t(`rq.lost.${r.deal.lost.reason}`))}</div>` : ''}
        </article>`;
    }

    function board(list) {
      const old = (r) => ['done', 'lost'].includes(r.stage) && Date.now() - Date.parse(r.deal?.stageAt || r.createdAt) > OLD_MS;
      let hidden = 0;
      const cols = STAGES.map((s) => {
        let items = list.filter((r) => r.stage === s);
        if (!st.showOld) { const before = items.length; items = items.filter((r) => !old(r)); hidden += before - items.length; }
        return `<section class="rqb__col rqb__col--${s}" data-rq-col="${s}">
            <h3 class="rqb__head">${esc(stageName(s))} <span class="muted">${items.length}</span></h3>
            <div class="rqb__cards">${items.map(card).join('') || `<p class="muted rqb__empty">—</p>`}</div>
          </section>`;
      }).join('');
      return `<p class="muted rqb__hint">${esc(t('rq.boardHint'))}${hidden ? ` <button type="button" class="link" data-rq-old>${esc(t('rq.showOld', { n: hidden }))}</button>` : ''}</p>
        <div class="rqb" data-rq-board>${cols}</div>`;
    }

    /* ------------------------------------------------------- Окна */

    function dialogEl() {
      let dlg = document.getElementById('rq-dialog');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'rq-dialog';
        dlg.className = 'sheet rq-sheet';
        document.body.append(dlg);
        dlg.addEventListener('close', () => { st.mode = null; st.id = null; st.msg = null; });
      }
      return dlg;
    }

    function paint() {
      const dlg = dialogEl();
      const r = reqById(st.id);
      if (!r) { if (dlg.open) dlg.close(); return; }
      const head = (title) => `<div class="sheet__head"><div><div class="muted">#${r.id} · ${esc(r.clientName || '—')}</div><h2>${esc(title)}</h2></div>
        <button type="button" class="icon-btn icon-btn--plain" data-rq-close aria-label="${esc(t('rq.close'))}">×</button></div>`;
      const msg = st.msg ? `<p class="md-status is-${st.msg.kind}" role="status">${esc(st.msg.text)}</p>` : '';
      let body = '';
      if (st.mode === 'card') {
        body = `${head(t('rq.cardTitle'))}${ctx.renderCard(r)}`;
      } else if (st.mode === 'confirm') {
        const p = st.preview;
        body = `${head(t('rq.confirmTitle'))}
          ${!p ? `<p class="muted">${esc(t('app.loading'))}</p>` : `
          <p class="rq-warn">⚠️ ${esc(t('rq.confirmWarn'))}</p>
          <p class="muted">${esc(t('rq.sendTo', { to: p.to || '—' }))}</p>
          ${p.already ? `<p class="muted">${esc(t('rq.alreadyConfirmed'))}</p>` : ''}
          <div class="rq-preview"><b>${esc(p.sign)}</b>
            <textarea class="search rq-preview__text" data-rq-text rows="8">${esc(p.text)}</textarea></div>
          ${p.canSend ? '' : `<p class="md-status is-error">${esc(t('rq.cantSend'))}</p>`}
          <div class="md-buttons"><button type="button" class="btn" data-rq-close>${esc(t('rq.cancel'))}</button>
            <button type="button" class="btn btn--primary" data-rq-send${p.canSend && !st.busy ? '' : ' disabled'}>${esc(t('rq.send'))}</button></div>`}${msg}`;
      } else if (st.mode === 'lost') {
        body = `${head(t('rq.loseTitle'))}
          <form class="rq-lost" data-rq-lost-form>
            ${LOST.map((k, i) => `<label class="check"><input type="radio" name="reason" value="${k}"${i === 0 ? ' checked' : ''}> ${esc(t(`rq.lost.${k}`))}</label>`).join('')}
            <textarea class="search" name="note" rows="2" maxlength="300" placeholder="${esc(t('rq.loseNote'))}"></textarea>
            <p class="muted">${esc(t('rq.noClientMsg'))}</p>
            <div class="md-buttons"><button type="button" class="btn" data-rq-close>${esc(t('rq.cancel'))}</button>
              <button type="submit" class="btn btn--danger"${st.busy ? ' disabled' : ''}>${esc(t('rq.loseDo'))}</button></div>${msg}
          </form>`;
      } else if (st.mode === 'move') {
        body = `${head(t('rq.moveTitle'))}
          <p>${esc(t('rq.moveAsk', { id: r.id, from: stageName(r.stage), to: stageName(st.stage) }))}</p>
          <p class="muted">${esc(t(st.stage === 'new' ? 'rq.moveNew' : r.stage === 'new' ? 'rq.moveTake' : 'rq.noClientMsg'))}</p>
          <div class="md-buttons"><button type="button" class="btn" data-rq-close>${esc(t('rq.cancel'))}</button>
            <button type="button" class="btn btn--primary" data-rq-move-do${st.busy ? ' disabled' : ''}>${esc(t('rq.moveDo'))}</button></div>${msg}`;
      } else if (st.mode === 'pick') {
        const o = st.options;
        body = `${head(t('rq.pickTitle', { model: o?.model || '' }))}
          ${!o ? `<p class="muted">${esc(t('app.loading'))}</p>` : o.free.length
            ? `<p class="muted">${esc(t('rq.pickFree', { from: dm(o.from), to: dm(o.to) }))}</p><div class="rq-pick">${o.free.map((v) => `<button type="button" class="btn" data-rq-pick="${v.vehicleId}">🚗 ${esc(v.model)} · ${esc(v.plate)}</button>`).join('')}</div>`
            : `<p class="md-status is-error">${esc(t('rq.noFree', { model: o.model, from: dm(o.from), to: dm(o.to) }))}</p>`}
          <div class="md-buttons"><button type="button" class="btn" data-rq-close>${esc(t('rq.cancel'))}</button>
            <button type="button" class="btn" data-rq-book-other="${r.id}">🔁 ${esc(t('rq.bookOther'))}</button></div>`;
      }
      dlg.innerHTML = `<div class="sheet__body">${body}</div>`;
      if (!dlg.open) dlg.showModal();
    }

    function openMode(mode, id, extra = {}) {
      Object.assign(st, { mode, id: Number(id), msg: null, busy: false, preview: null, options: null, stage: null }, extra);
      paint();
    }

    /** После обновления списка — открытое окно с карточкой тоже обновить */
    function afterRender() {
      const dlg = document.getElementById('rq-dialog');
      if (dlg?.open && st.mode === 'card' && !dlg.querySelector('form [name]:focus, textarea:focus')) paint();
    }

    /* ------------------------------------------------------ Действия */

    const bookingPrefill = (r, vehicleId, client) => ({
      vehicleId: vehicleId || undefined, bookFrom: r.dateFrom || undefined, bookTo: r.dateTo || undefined,
      clientName: client?.name || r.clientName || undefined, clientPhone: client?.phone || r.clientPhone || undefined, requestId: r.id
    });

    /** Новую заявку, по которой начали действовать (бронь, выдача), сначала взять — в группы уйдёт «взял(а)» */
    async function takeFirst(r) {
      if (r.status !== 'new') return true;
      try {
        await api('/requests/take', { body: { id: r.id } });
        ctx.reload();
        return true;
      } catch (err) {
        ctx.flash(t(err.code === 'already_taken' ? 'rq.alreadyTaken' : 'rq.failed'));
        ctx.reload();
        return false;
      }
    }

    async function bookThis(r) {
      if (!(await takeFirst(r))) return;
      openMode('pick', r.id);
      try { st.options = await api(`/requests/deal?id=${r.id}`); } catch { st.options = { model: '', free: [], from: r.dateFrom, to: r.dateTo }; }
      // Одна свободная — сразу форма брони; несколько — выбрать; нет — сказать и предложить другой авто
      if (st.options.free.length === 1) { dialogEl().close(); ctx.openBooking(bookingPrefill(r, st.options.free[0].vehicleId, st.options.client)); return; }
      paint();
    }

    async function bookOther(r) {
      if (!(await takeFirst(r))) return;
      let client = null;
      try { client = (await api(`/requests/deal?id=${r.id}`)).client; } catch { /* без телефона */ }
      if (dialogEl().open) dialogEl().close();
      ctx.openBooking(bookingPrefill(r, null, client));
    }

    async function issue(r) {
      if (!(await takeFirst(r))) return;
      const b = r.deal?.booking;
      if (dialogEl().open) dialogEl().close();
      // По брони — договор с её техникой, датами и клиентом (предоплата учтётся); без брони — данные из заявки
      if (b?.state === 'active' && b.vehicleId) {
        ctx.newContract({ vehicleId: b.vehicleId, from: `${b.from}T12:00`, to: `${b.to}T12:00`, renter: { name: b.clientName || r.clientName || '', phone: b.clientPhone || r.clientPhone || '' }, autoBooking: true, requestId: r.id });
      } else ctx.newContract({ requestId: r.id });
    }

    async function openConfirm(r) {
      openMode('confirm', r.id);
      try { st.preview = await api(`/requests/confirm?id=${r.id}`); } catch (err) {
        st.preview = null;
        st.msg = { kind: 'error', text: t(err.code === 'no_booking' ? 'rq.noBooking' : 'rq.failed') };
      }
      paint();
    }

    async function send() {
      const text = document.querySelector('#rq-dialog [data-rq-text]')?.value || '';
      st.busy = true; paint();
      try {
        await api('/requests/confirm', { body: { id: st.id, text } });
        dialogEl().close();
        ctx.flash(t('rq.confirmSent'));
        await ctx.reload();
      } catch (err) {
        st.busy = false;
        st.msg = { kind: 'error', text: t(err.code === 'send_failed' ? 'rq.sendFailed' : err.code === 'no_channel' ? 'rq.cantSend' : 'rq.failed') };
        if (st.preview) st.preview.text = text;
        paint();
      }
    }

    async function setStage(id, stage, extra = {}) {
      st.busy = true; paint();
      try {
        await api('/requests/stage', { body: { id, stage, ...extra } });
        dialogEl().close();
        await ctx.reload();
      } catch (err) {
        st.busy = false;
        st.msg = { kind: 'error', text: t(err.code === 'already_taken' ? 'rq.alreadyTaken' : err.code === 'not_yours' ? 'req.notYours' : 'rq.failed') };
        paint();
      }
    }

    function onClick(event) {
      const el = event.target;
      const pick = (sel) => el.closest(sel);
      let b;
      if (pick('[data-rq-close]')) { dialogEl().close(); return true; }
      if ((b = pick('[data-rq-card]')) && !pick('button, a')) { openMode('card', b.dataset.rqCard); return true; }
      if ((b = pick('[data-rq-book]'))) { const r = reqById(b.dataset.rqBook); if (r) bookThis(r); return true; }
      if ((b = pick('[data-rq-book-other]'))) { const r = reqById(b.dataset.rqBookOther); if (r) bookOther(r); return true; }
      if ((b = pick('[data-rq-pick]'))) { const r = reqById(st.id); if (r) { dialogEl().close(); ctx.openBooking(bookingPrefill(r, Number(b.dataset.rqPick), st.options?.client)); } return true; }
      if ((b = pick('[data-rq-confirm]'))) { const r = reqById(b.dataset.rqConfirm); if (r) openConfirm(r); return true; }
      if (pick('[data-rq-send]')) { send(); return true; }
      if ((b = pick('[data-rq-issue]'))) { const r = reqById(b.dataset.rqIssue); if (r) issue(r); return true; }
      if ((b = pick('[data-rq-lose]'))) { openMode('lost', b.dataset.rqLose); return true; }
      if ((b = pick('[data-rq-reopen]'))) { openMode('move', b.dataset.rqReopen, { stage: 'work', reopen: true }); return true; }
      if (pick('[data-rq-move-do]')) { setStage(st.id, st.stage, st.reopen ? { reopen: true } : {}); return true; }
      if ((b = pick('[data-rq-contract]'))) { if (dialogEl().open) dialogEl().close(); ctx.openContract(Number(b.dataset.rqContract)); return true; }
      if (pick('[data-rq-old]')) { st.showOld = true; ctx.rerender(); return true; }
      return false;
    }

    function onSubmit(event) {
      const form = event.target.closest?.('[data-rq-lost-form]');
      if (!form) return false;
      event.preventDefault();
      setStage(st.id, 'lost', { reason: form.elements.reason.value, note: form.elements.note.value });
      return true;
    }

    /* ------------------------------------- Перетаскивание (компьютер) */

    function bindDrag() {
      document.addEventListener('dragstart', (e) => {
        const c = e.target.closest?.('[data-rq-card]');
        if (!c) return;
        st.drag = Number(c.dataset.rqCard);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(st.drag));
        c.classList.add('is-drag');
      });
      document.addEventListener('dragend', (e) => {
        e.target.closest?.('[data-rq-card]')?.classList.remove('is-drag');
        document.querySelectorAll('.rqb__col.is-over').forEach((x) => x.classList.remove('is-over'));
      });
      document.addEventListener('dragover', (e) => {
        const col = e.target.closest?.('[data-rq-col]');
        if (!col || !st.drag) return;
        e.preventDefault();
        document.querySelectorAll('.rqb__col.is-over').forEach((x) => { if (x !== col) x.classList.remove('is-over'); });
        col.classList.add('is-over');
      });
      document.addEventListener('drop', (e) => {
        const col = e.target.closest?.('[data-rq-col]');
        if (!col || !st.drag) return;
        e.preventDefault();
        col.classList.remove('is-over');
        const r = reqById(st.drag);
        st.drag = null;
        const stage = col.dataset.rqCol;
        if (!r || r.stage === stage) return;
        if (stage === 'lost') openMode('lost', r.id);
        else openMode('move', r.id, { stage, reopen: false });
      });
    }
    bindDrag();

    return { stagePill, cardBlock, board, onClick, onSubmit, afterRender, openCard: (id) => openMode('card', id) };
  }

  window.STAFF_REQCRM = { create };
})();
