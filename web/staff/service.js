/*
 * Вкладка «🔧 Сервис»: заявки механику.
 *   Сами ставятся: ТО (пора / скоро — по сервисной книжке), «Нужен ремонт» и «в ремонте» из «Парка»,
 *   «Подготовка к выдаче» перед бронью (если включено в «Настройках» → «🔧 ТО техники»).
 *   Остальное ставят сотрудники кнопкой «＋ Заявка механику».
 *   Этапы: Новая → Принял → В работе → Ждёт запчасти → Готово / Отменена.
 *   Ведёт механик («🔧 Сервис: меняет»); менеджер («смотрит») видит всё, ставит заявки и пишет комментарии.
 *   «Готово» — запись в сервисную книжку (пробег, что сделали) и «техника свободна».
 * Сервер — serviceJobs.js. Тексты — i18n (sv.*).
 */
(function () {
  'use strict';

  const STAGES = ['new', 'accepted', 'work', 'parts', 'done', 'lost'];
  const OPEN = ['new', 'accepted', 'work', 'parts'];
  const KINDS = ['maintenance', 'repair', 'prep', 'task'];
  const ICON = { maintenance: '🛢', repair: '🔧', prep: '🧽', task: '🗂' };
  const TYPE_ICON = { scooter: '🛵', motorcycle: '🏍', car: '🚗' };
  const PRIO = { urgent: 0, high: 1, normal: 2 };
  // Закрытые старше недели — под кнопкой «показать»
  const OLD_MS = 7 * 86400000;
  // «Готово» по ТО: масло и масляный фильтр отмечены сразу
  const DEFAULT_WORKS = { maintenance: ['oil', 'oil_filter'] };
  const VIEW_KEY = 'sv_view';

  function savedView() {
    try {
      const v = localStorage.getItem(VIEW_KEY);
      if (v === 'board' || v === 'list') return v;
    } catch { /* приватный режим */ }
    try { return window.matchMedia('(max-width: 720px)').matches ? 'list' : 'board'; } catch { return 'board'; }
  }

  function create(ctx) {
    const { api, t, esc } = ctx;
    const st = {
      data: null, failed: false, loading: false, kind: '', mine: false, view: savedView(), showOld: false,
      mode: null, id: null, busy: false, msg: null, comment: false, flash: null
    };
    let flashTimer = null;

    const num = (n) => new Intl.NumberFormat('en-US').format(n);
    const dm = (iso) => (iso ? `${String(iso).slice(8, 10)}.${String(iso).slice(5, 7)}` : '');
    const dueText = (due) => (due ? `${dm(due)}${due.length > 10 ? ` ${due.slice(11, 16)}` : ''}` : '');
    const today = () => st.data?.today || new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    const jobs = () => st.data?.jobs || [];
    const byId = (id) => jobs().find((x) => x.id === Number(id)) || null;
    const no = (x) => t('sv.no', { id: x.id });
    const stageName = (s) => t(`sv.stage.${s}`);
    const overdue = (x) => OPEN.includes(x.stage) && Boolean(x.due) && x.due.slice(0, 10) < today();
    const ago = (min) => (min >= 1440 ? t('sv.days', { n: Math.floor(min / 1440) }) : min >= 60 ? t('sv.hours', { n: Math.floor(min / 60) }) : t('sv.minutes', { n: min }));
    const errText = (err) => {
      for (const key of [`sv.err.${err?.code}`, `cr.err.${err?.code}`]) if (t(key) !== key) return t(key);
      return t('sv.err.failed');
    };

    /* ------------------------------------------------------------ Данные */

    async function load() {
      if (st.loading) return;
      st.loading = true;
      try {
        st.data = await api('/service');
        st.failed = false;
      } catch {
        if (!st.data) st.failed = true;
      } finally {
        st.loading = false;
      }
      ctx.rerender();
      afterLoad();
    }

    /** Новых (не принятых) — значок на вкладке у механика */
    const newCount = () => (st.data?.lead ? jobs().filter((x) => x.stage === 'new').length : 0);

    function flash(text, kind = 'ok') {
      st.flash = { text, kind };
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => { st.flash = null; ctx.rerender(); }, 7000);
    }

    /* ------------------------------------------------------------ Тексты заявки */

    function titleOf(x) {
      if (x.kind === 'maintenance') return t(x.info?.level === 'due' ? 'sv.t.toDue' : 'sv.t.toSoon');
      if (x.kind === 'repair') return t(x.info?.state === 'in_repair' ? 'sv.t.inRepair' : 'sv.t.repair');
      if (x.kind === 'prep') return t('sv.t.prep', { day: dm(x.info?.pickup || x.due) });
      return x.title || '—';
    }

    function infoLine(x) {
      const i = x.info || {};
      if (x.kind === 'maintenance') {
        const parts = [];
        if (i.kmLeft !== null && i.kmLeft !== undefined) parts.push(i.kmLeft <= 0 ? t('sv.kmOver', { n: num(-i.kmLeft) }) : t('sv.kmLeft', { n: num(i.kmLeft) }));
        if (i.daysLeft !== null && i.daysLeft !== undefined) parts.push(i.daysLeft <= 0 ? t('sv.daysOver', { n: -i.daysLeft }) : t('sv.daysLeft', { n: i.daysLeft }));
        if (i.nextKm) parts.push(t('sv.nextKm', { n: num(i.nextKm) }));
        return parts.join(' · ');
      }
      if (x.kind === 'prep') return i.text || '';
      if (x.kind === 'repair' && i.src === 'ws') return t('sv.fromWs');
      if (x.kind === 'repair' && i.src === 'park') return t('sv.fromPark');
      return '';
    }

    const vehicleText = (x) => (x.plate ? `${TYPE_ICON[x.type] || '🚗'} ${esc(x.model || '')}${x.model ? ' · ' : ''}<b>${esc(x.plate)}</b>` : '');
    const statusPill = (x) => (x.vehicleStatus ? ` <span class="pill pill--${esc(x.vehicleStatus)}">${esc(t(`status.${x.vehicleStatus}`))}</span>` : '');
    const prioMark = (x) => (x.priority === 'urgent' ? ' 🔥' : x.priority === 'high' ? ' ❗' : '');
    const prioPill = (x) => (x.priority === 'urgent' ? `<span class="pill rq-pill--lost">🔥 ${esc(t('sv.p.urgent'))}</span>` : x.priority === 'high' ? `<span class="pill rq-pill--booked">❗ ${esc(t('sv.p.high'))}</span>` : '');

    /* ------------------------------------------------------------ Список и доска */

    const isMine = (x) => x.mine || x.own || (st.data?.lead && !x.toEmail && x.stage === 'new');
    function visible() {
      return jobs().filter((x) => (!st.kind || x.kind === st.kind) && (!st.mine || isMine(x)));
    }
    const isOld = (x) => !OPEN.includes(x.stage) && Date.now() - Date.parse(x.stageAt || x.createdAt) > OLD_MS;
    const order = (a, b) => (overdue(b) - overdue(a)) || (PRIO[a.priority] - PRIO[b.priority])
      || String(a.due || '9999').localeCompare(String(b.due || '9999')) || String(a.createdAt).localeCompare(String(b.createdAt));
    const closedOrder = (a, b) => String(b.stageAt || '').localeCompare(String(a.stageAt || ''));

    function mini(x) {
      const late = overdue(x);
      const info = x.kind === 'maintenance' ? infoLine(x) : '';
      return `<article class="rqc svc-c svc-c--${x.stage}${x.mine ? ' svc-c--mine' : ''}${late ? ' svc-c--late' : ''}" data-sv-card="${x.id}" tabindex="0">
          <div class="rqc__top"><b>${ICON[x.kind] || ''} ${esc(no(x))}</b>${prioMark(x)}${x.due ? ` <span class="rqc__due${late ? ' is-late' : ''}">⏰ ${esc(dueText(x.due))}</span>` : ''}</div>
          <div class="rqc__who">${esc(titleOf(x))}</div>
          ${x.plate ? `<div class="rqc__what">${vehicleText(x)}${statusPill(x)}</div>` : ''}
          ${info ? `<div class="rqc__by muted">${esc(info)}</div>` : ''}
          <div class="rqc__by muted">👤 ${esc(x.to || t('sv.nobody'))}${x.stage === 'new' ? ` · <span class="svc-wait">⏱ ${esc(ago(x.idle))}</span>` : ''}${x.notes?.some((n) => n.kind === 'comment') ? ' · 💬' : ''}</div>
        </article>`;
    }

    function board(list) {
      let hidden = 0;
      const cols = STAGES.map((s) => {
        let items = list.filter((x) => x.stage === s);
        if (!st.showOld) { const n = items.length; items = items.filter((x) => !isOld(x)); hidden += n - items.length; }
        items.sort(OPEN.includes(s) ? order : closedOrder);
        return `<section class="rqb__col svc-col--${s}">
            <h3 class="rqb__head">${esc(stageName(s))} <span class="muted">${items.length}</span></h3>
            <div class="rqb__cards">${items.map(mini).join('') || '<p class="muted rqb__empty">—</p>'}</div>
          </section>`;
      }).join('');
      return `${hidden ? `<p class="muted rqb__hint"><button type="button" class="link" data-sv-old>${esc(t('sv.showOld', { n: hidden }))}</button></p>` : ''}
        <div class="rqb svc-board">${cols}</div>`;
    }

    function listView(list) {
      const open = OPEN.map((s) => {
        const items = list.filter((x) => x.stage === s).sort(order);
        if (!items.length) return '';
        return `<section class="svc-group"><h3 class="svc-group__head">${esc(stageName(s))} <span class="muted">${items.length}</span></h3>
          <div class="svc-group__cards">${items.map(mini).join('')}</div></section>`;
      }).join('');
      const closed = list.filter((x) => !OPEN.includes(x.stage) && (st.showOld || !isOld(x))).sort(closedOrder);
      const old = st.showOld ? 0 : list.filter((x) => !OPEN.includes(x.stage) && isOld(x)).length;
      return `${open || `<div class="card empty">${esc(t('sv.noOpen'))}</div>`}
        ${closed.length ? `<details class="svc-group svc-closed"><summary class="svc-group__head">${esc(t('sv.closed'))} <span class="muted">${closed.length}</span></summary>
          <div class="svc-group__cards">${closed.map(mini).join('')}</div></details>` : ''}
        ${old ? `<p class="muted"><button type="button" class="link" data-sv-old>${esc(t('sv.showOld', { n: old }))}</button></p>` : ''}`;
    }

    function render() {
      if (st.failed) return `<div class="svc"><div class="card empty">${esc(t('sv.loadFailed'))}</div></div>`;
      if (!st.data) return `<div class="svc"><div class="card empty">${esc(t('app.loading'))}</div></div>`;
      const all = jobs();
      const openCount = (kind) => all.filter((x) => OPEN.includes(x.stage) && (!kind || x.kind === kind)).length;
      const kinds = ['', ...KINDS].filter((k) => !k || k !== 'prep' || st.data.prep || all.some((x) => x.kind === 'prep'));
      const chip = (k) => `<button type="button" class="chip" data-sv-kind="${k}" aria-pressed="${st.kind === k}">${k ? `${ICON[k]} ` : ''}${esc(t(k ? `sv.k.${k}` : 'sv.k.all'))} <span class="muted">${openCount(k)}</span></button>`;
      const late = all.filter(overdue).length;
      const newN = all.filter((x) => x.stage === 'new').length;
      const list = visible();
      return `<div class="svc">
        <div class="svc-head">
          <div class="svc-head__sum">${newN ? `<span class="pill pill--rent">🆕 ${esc(t('sv.newN', { n: newN }))}</span>` : ''}${late ? ` <span class="pill rq-pill--lost">⏰ ${esc(t('sv.lateN', { n: late }))}</span>` : ''}${!newN && !late ? `<span class="muted">${esc(t('sv.allGood'))}</span>` : ''}</div>
          <button type="button" class="btn btn--primary btn--small" data-sv-new>＋ ${esc(t('sv.newBtn'))}</button>
        </div>
        <div class="chips svc-kinds">${kinds.map(chip).join('')}</div>
        <div class="chips svc-toggles">
          <button type="button" class="chip" data-sv-mine="0" aria-pressed="${!st.mine}">${esc(t('sv.all'))}</button>
          <button type="button" class="chip" data-sv-mine="1" aria-pressed="${st.mine}" title="${esc(t(st.data.lead ? 'sv.mineHintLead' : 'sv.mineHint'))}">${esc(t('sv.mine'))}</button>
          <span class="svc-sep"></span>
          <button type="button" class="chip" data-sv-view="list" aria-pressed="${st.view === 'list'}">☰ ${esc(t('sv.viewList'))}</button>
          <button type="button" class="chip" data-sv-view="board" aria-pressed="${st.view === 'board'}">▦ ${esc(t('sv.viewBoard'))}</button>
        </div>
        ${st.flash ? `<p class="md-status is-${st.flash.kind}" role="status">${esc(st.flash.text)}</p>` : ''}
        ${st.data.lead ? '' : `<p class="muted svc-note">${esc(t('sv.viewOnly'))}</p>`}
        ${st.view === 'board' ? board(list) : listView(list)}
      </div>`;
    }

    /* ------------------------------------------------------------ Карточка */

    function noteLine(n) {
      const [text, book] = String(n.text || '').split(/ · (?=book:)/);
      let what;
      if (n.kind === 'comment') what = `💬 ${esc(n.text)}`;
      else if (n.kind.startsWith('stage_')) {
        const isBook = /^book:/.test(text);
        what = `→ <b>${esc(stageName(n.kind.slice(6)))}</b>${text && !isBook ? ` — ${esc(text)}` : ''}${book || isBook ? ` · 📒 ${esc(t('sv.bookSaved'))}` : ''}`;
      } else if (n.kind === 'assign') what = esc(t('sv.note.assign', { name: n.text || t('sv.nobody') }));
      else if (n.kind === 'edit') what = esc(t('sv.note.edit'));
      else if (n.kind === 'auto') what = esc(t('sv.note.auto'));
      else if (n.kind === 'auto_done' || n.kind === 'auto_lost') {
        const key = `sv.auto.${n.text}`;
        what = `→ <b>${esc(stageName(n.kind === 'auto_done' ? 'done' : 'lost'))}</b> — ${esc(t(key) !== key ? t(key) : n.text || '')}`;
      } else return '';
      return `<li><span class="muted">${esc(ctx.dateTime(n.at))} · ${esc(n.by || t('sv.portal'))}:</span> ${what}</li>`;
    }

    // Механик без почты в «Доступах» — виден в списке серым: поставить ему заявку нельзя, пока не добавят почту
    const noEmailOpts = () => (st.data.noEmail || []).map((name) => `<option value="" disabled>${esc(name)} — ${esc(t('sv.noEmail'))}</option>`).join('');

    function assignSelect(x) {
      const list = [...(st.data.mechanics || [])];
      const me = st.data.me;
      if (!list.some((m) => m.email === me) && st.data.lead) list.push({ email: me, name: t('sv.me') });
      if (x.toEmail && !list.some((m) => m.email === x.toEmail)) list.push({ email: x.toEmail, name: x.to || x.toEmail });
      const opts = [`<option value="">${esc(t('sv.nobody'))}</option>`, ...list.map((m) => `<option value="${esc(m.email)}"${x.toEmail === m.email ? ' selected' : ''}>${esc(m.name)}${m.email === me && m.name !== t('sv.me') ? ` (${esc(t('sv.me'))})` : ''}</option>`), noEmailOpts()].join('');
      return `<label class="field svc-assign">${esc(t('sv.to'))}<select data-sv-assign="${x.id}"${st.busy ? ' disabled' : ''}>${opts}</select></label>`;
    }

    function buttons(x) {
      const a = x.actions || {};
      const b = [];
      if (a.accept) b.push(`<button type="button" class="btn btn--small btn--primary" data-sv-go="accepted">✋ ${esc(t('sv.accept'))}</button>`);
      if (a.work) b.push(`<button type="button" class="btn btn--small${a.accept ? '' : ' btn--primary'}" data-sv-go="work">▶ ${esc(t(x.stage === 'parts' ? 'sv.resume' : 'sv.work'))}</button>`);
      if (a.parts) b.push(`<button type="button" class="btn btn--small" data-sv-go="parts">⏸ ${esc(t('sv.parts'))}</button>`);
      if (a.done) b.push(`<button type="button" class="btn btn--small${a.accept || a.work ? '' : ' btn--primary'}" data-sv-go="done">✔ ${esc(t('sv.done'))}</button>`);
      if (a.edit) b.push(`<button type="button" class="btn btn--small" data-sv-edit>✏ ${esc(t('sv.edit'))}</button>`);
      if (!st.comment) b.push(`<button type="button" class="btn btn--small" data-sv-comment>💬 ${esc(t('sv.comment'))}</button>`);
      if (a.cancel) b.push(`<button type="button" class="btn btn--small btn--danger-text" data-sv-go="lost">✖ ${esc(t('sv.cancel'))}</button>`);
      const form = st.comment ? `<form class="req-note-form" data-sv-comment-form>
          <textarea class="search" name="text" rows="2" maxlength="2000" required placeholder="${esc(t('sv.commentPh'))}"></textarea>
          <div class="req__actions"><button type="submit" class="btn btn--small btn--primary"${st.busy ? ' disabled' : ''}>${esc(t('sv.commentSave'))}</button>
          <button type="button" class="btn btn--small" data-sv-comment-cancel>${esc(t('sv.back'))}</button></div></form>` : '';
      return `<div class="req__actions rq-actions">${b.join('')}</div>${form}`;
    }

    function fullCard(x) {
      const late = overdue(x);
      const info = infoLine(x);
      const notes = (x.notes || []).map(noteLine).filter(Boolean);
      return `<article class="card req svc-card${late ? ' req--late' : ''}">
          <div class="req__head">
            <span class="pill rq-pill svc-pill--${x.stage}">${esc(stageName(x.stage))}</span>
            <span class="pill">${ICON[x.kind] || ''} ${esc(t(`sv.k.${x.kind}`))}</span>
            ${prioPill(x)}
            <span class="req__time">${esc(ctx.dateTime(x.createdAt))}</span>
          </div>
          <div class="req__line"><b>${esc(titleOf(x))}</b></div>
          ${x.plate ? `<div class="req__line">${vehicleText(x)}${statusPill(x)}${x.repair === 'needs_repair' ? ` <span class="pill rq-pill--booked">${esc(t('sv.needsRepair'))}</span>` : ''}</div>` : ''}
          ${info ? `<div class="req__line">${{ prep: '📋 ', repair: 'ℹ️ ' }[x.kind] || '🛢 '}${esc(info)}</div>` : ''}
          ${x.details ? `<div class="req__line">${esc(x.details).replace(/\n/g, '<br>')}</div>` : ''}
          ${x.due ? `<div class="req__line${late ? ' rt-late' : ''}">⏰ ${esc(t(late ? 'sv.overdue' : 'sv.dueLine', { due: dueText(x.due) }))}</div>` : ''}
          <div class="req__line">👤 ${esc(x.auto ? t('sv.fromPortal') : x.from || '—')} → <b>${esc(x.to || t('sv.nobody'))}</b></div>
          ${x.actions?.assign ? assignSelect(x) : ''}
          ${notes.length ? `<ul class="req-notes">${notes.join('')}</ul>` : ''}
          ${buttons(x)}
        </article>`;
    }

    /* ------------------------------------------------------------ Окна */

    function dialogEl() {
      let dlg = document.getElementById('sv-dialog');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'sv-dialog';
        dlg.className = 'sheet rq-sheet svc-sheet';
        document.body.append(dlg);
        dlg.addEventListener('close', () => { st.mode = null; st.id = null; st.msg = null; st.comment = false; });
        dlg.addEventListener('click', onDialogClick);
        dlg.addEventListener('submit', onDialogSubmit);
        dlg.addEventListener('change', onDialogChange);
      }
      return dlg;
    }

    function stageForm(x, stage) {
      const hasVehicle = Boolean(x.vehicleId);
      const inService = x.vehicleStatus === 'service';
      const parts = [];
      if (stage === 'work' && hasVehicle && x.vehicleStatus === 'free') {
        parts.push(`<label class="check"><input type="checkbox" name="repair"${x.kind === 'repair' ? ' checked' : ''}> ${esc(t('sv.putRepair'))}</label>
          <p class="muted">${esc(t('sv.putRepairHint'))}</p>`);
      }
      if (stage === 'done' && hasVehicle && x.kind !== 'prep') {
        const works = st.data.works || [];
        const on = DEFAULT_WORKS[x.kind] || [];
        parts.push(`<fieldset class="cr-works svc-book"><legend>📒 ${esc(t('sv.bookTitle'))}</legend>
          <label class="field">${esc(t('sv.km'))}<input class="search" name="km" inputmode="numeric" maxlength="9" placeholder="${esc(x.info?.mileage ? num(x.info.mileage) : '')}"></label>
          <div class="svc-works">${works.map((w) => `<label class="check"><input type="checkbox" name="w_${w}"${on.includes(w) ? ' checked' : ''}> ${esc(t(`cr.w.${w}`))}</label>`).join('')}</div>
          <label class="field">${esc(t('sv.other'))}<input class="search" name="other" maxlength="120"></label>
          <p class="muted">${esc(t('sv.bookHint'))}</p></fieldset>`);
      }
      if ((stage === 'done' || stage === 'lost') && hasVehicle && inService) {
        parts.push(`<label class="check"><input type="checkbox" name="free"${stage === 'done' || x.repairSet ? ' checked' : ''}> ${esc(t('sv.freeIt'))}</label>`);
      }
      const notePh = { work: 'sv.notePhWork', parts: 'sv.notePhParts', done: 'sv.notePhDone', lost: 'sv.notePhLost' }[stage];
      const who = !x.auto && x.fromEmail && !x.own ? `<p class="muted">${esc(t('sv.tellFrom', { name: x.from }))}</p>` : '';
      return `<form class="rq-lost svc-stage" data-sv-stage-form="${stage}">
          <p><b>${esc(titleOf(x))}</b>${x.plate ? ` · ${vehicleText(x)}` : ''}</p>
          ${parts.join('')}
          <textarea class="search" name="note" rows="2" maxlength="500" placeholder="${esc(t(notePh))}"${stage === 'parts' ? ' required' : ''}></textarea>
          ${stage === 'done' || stage === 'lost' ? who : ''}
          <div class="md-buttons"><button type="button" class="btn" data-sv-to-card>${esc(t('sv.back'))}</button>
            <button type="submit" class="btn ${stage === 'lost' ? 'btn--danger' : 'btn--primary'}"${st.busy ? ' disabled' : ''}>${esc(t(`sv.do.${stage}`))}</button></div>
        </form>`;
    }

    function taskForm(x) {
      const vehicles = [...ctx.vehicles()].filter((v) => v.plate).sort((a, b) => String(a.plate).localeCompare(String(b.plate)));
      const vName = (v) => [v.clientModel || [v.brand, v.model].filter(Boolean).join(' '), v.plate].filter(Boolean).join(' · ');
      const groups = ['scooter', 'motorcycle', 'car'].map((type) => {
        const list = vehicles.filter((v) => v.type === type);
        return list.length ? `<optgroup label="${esc(t(`type.${type}`))}">${list.map((v) => `<option value="${esc(v.id)}"${x?.vehicleId === v.id ? ' selected' : ''}>${esc(vName(v))}</option>`).join('')}</optgroup>` : '';
      }).join('');
      const others = vehicles.filter((v) => !['scooter', 'motorcycle', 'car'].includes(v.type)).map((v) => `<option value="${esc(v.id)}"${x?.vehicleId === v.id ? ' selected' : ''}>${esc(vName(v))}</option>`).join('');
      const mech = st.data.mechanics || [];
      const due = x?.due || '';
      return `<form class="rt-form" data-sv-task-form="${x?.id || ''}">
          ${vehicles.length ? `<label class="field">${esc(t('sv.vehicle'))}<select name="vehicleId"><option value="">${esc(t('sv.noVehicle'))}</option>${groups}${others}</select></label>` : ''}
          <label class="field">${esc(t('sv.title'))}<input class="search" name="title" maxlength="200" required value="${esc(x?.title || '')}" placeholder="${esc(t('sv.titlePh'))}"></label>
          <label class="field">${esc(t('sv.details'))}<textarea class="search" name="details" rows="3" maxlength="3000" placeholder="${esc(t('sv.detailsPh'))}">${esc(x?.details || '')}</textarea></label>
          <label class="field">${esc(t('sv.to'))}<select name="assignee"><option value="">${esc(t(mech.length ? 'sv.anyMechanic' : 'sv.nobody'))}</option>${mech.map((m) => `<option value="${esc(m.email)}"${x?.toEmail === m.email ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}${noEmailOpts()}</select></label>
          <div class="rt-form__row">
            <label class="field">${esc(t('sv.due'))}<input class="search" type="date" name="dueDate" value="${esc(due.slice(0, 10))}"></label>
            <label class="field">${esc(t('sv.dueTime'))}<input class="search" type="time" name="dueTime" value="${esc(due.slice(11, 16))}"></label>
            <label class="field">${esc(t('sv.priority'))}<select name="priority">${['normal', 'high', 'urgent'].map((p) => `<option value="${p}"${(x?.priority || 'normal') === p ? ' selected' : ''}>${esc(t(`sv.p.${p}`))}</option>`).join('')}</select></label>
          </div>
          <p class="muted">${esc(t('sv.notifyNote'))}</p>
          <div class="md-buttons"><button type="button" class="btn" data-sv-close>${esc(t('sv.cancelForm'))}</button>
            <button type="submit" class="btn btn--primary"${st.busy ? ' disabled' : ''}>${esc(t(x ? 'sv.save' : 'sv.create'))}</button></div>
        </form>`;
    }

    function paint() {
      const dlg = dialogEl();
      const x = st.mode === 'new' ? null : byId(st.id);
      if (st.mode !== 'new' && !x) { if (dlg.open) dlg.close(); return; }
      const head = (title, sub) => `<div class="sheet__head"><div><div class="muted">${esc(sub || '')}</div><h2>${esc(title)}</h2></div>
        <button type="button" class="icon-btn icon-btn--plain" data-sv-close aria-label="${esc(t('sv.close'))}">×</button></div>`;
      const msg = st.msg ? `<p class="md-status is-${st.msg.kind}" role="status">${esc(st.msg.text)}</p>` : '';
      let body = '';
      if (st.mode === 'card') body = `${head(titleOf(x), `${ICON[x.kind] || ''} ${no(x)}`)}${fullCard(x)}${msg}`;
      else if (st.mode === 'new' || st.mode === 'edit') body = `${head(t(x ? 'sv.editTitle' : 'sv.newTitle'), x ? no(x) : '')}${taskForm(x)}${msg}`;
      else if (STAGES.includes(st.mode)) body = `${head(t(`sv.go.${st.mode}`), no(x))}${stageForm(x, st.mode)}${msg}`;
      dlg.innerHTML = `<div class="sheet__body">${body}</div>`;
      if (!dlg.open) dlg.showModal();
    }

    function open(mode, id = null) {
      Object.assign(st, { mode, id: id === null ? null : Number(id), msg: null, busy: false, comment: false });
      paint();
    }

    /** После загрузки — открытую карточку тоже обновить (если в ней ничего не вводят) */
    function afterLoad() {
      const dlg = document.getElementById('sv-dialog');
      if (dlg?.open && st.mode === 'card' && !st.comment && !st.busy && !dlg.querySelector('textarea:focus, input:focus, select:focus')) paint();
    }

    /** Открыть заявку (из игры, из уведомления) */
    async function openCard(id) {
      if (!st.data) await load().catch(() => {});
      if (byId(id)) open('card', id);
    }

    function openNew() {
      if (!st.data) { load().then(() => open('new')).catch(() => {}); return; }
      open('new');
    }

    /* ------------------------------------------------------------ Действия */

    async function call(path, body, { okText = null, close = false } = {}) {
      if (st.busy) return false;
      st.busy = true;
      st.msg = null;
      if (dialogEl().open) paint();
      try {
        const r = await api(path, { body });
        st.busy = false;
        st.comment = false;
        if (r.warn === 'status_failed') flash(t('sv.warn.status'), 'error');
        else if (okText) flash(okText);
        if (r.job && st.data) {
          const i = st.data.jobs.findIndex((j) => j.id === r.job.id);
          const job = { ...r.job, vehicleStatus: r.job.vehicleStatus || (i >= 0 ? st.data.jobs[i].vehicleStatus : null) };
          if (i >= 0) st.data.jobs[i] = job; else st.data.jobs.unshift(job);
        }
        if (close && dialogEl().open) dialogEl().close();
        else if (dialogEl().open) { st.mode = 'card'; st.id = r.job?.id || st.id; paint(); }
        ctx.rerender();
        // Статус техники мог поменяться — портал освежит «Парк» и эту вкладку
        if (ctx.onChanged) ctx.onChanged(r); else load();
        return true;
      } catch (err) {
        st.busy = false;
        st.msg = { kind: 'error', text: errText(err) };
        if (dialogEl().open) paint(); else flash(st.msg.text, 'error');
        return false;
      }
    }

    /** Нажали этап: без вопросов — «Принял»; «В работу» — сразу, если не про статус техники; остальное — окно */
    function go(x, stage) {
      if (stage === 'accepted') return call('/service/stage', { id: x.id, stage }, { okText: t('sv.ok.accepted', { no: no(x) }) });
      if (stage === 'work' && !(x.vehicleId && x.vehicleStatus === 'free')) return call('/service/stage', { id: x.id, stage }, { okText: t('sv.ok.work', { no: no(x) }) });
      st.mode = stage;
      st.msg = null;
      paint();
      return null;
    }

    function onDialogClick(event) {
      const dlg = dialogEl();
      if (event.target === dlg || event.target.closest('[data-sv-close]')) { dlg.close(); return; }
      const x = byId(st.id);
      if (event.target.closest('[data-sv-to-card]')) { st.mode = 'card'; st.msg = null; paint(); return; }
      const goBtn = event.target.closest('[data-sv-go]');
      if (goBtn && x) { go(x, goBtn.dataset.svGo); return; }
      if (event.target.closest('[data-sv-edit]') && x) { st.mode = 'edit'; st.msg = null; paint(); return; }
      if (event.target.closest('[data-sv-comment]') && x) { st.comment = true; paint(); dlg.querySelector('[data-sv-comment-form] textarea')?.focus(); return; }
      if (event.target.closest('[data-sv-comment-cancel]')) { st.comment = false; paint(); }
    }

    function onDialogChange(event) {
      const sel = event.target.closest('[data-sv-assign]');
      if (!sel) return;
      const x = byId(sel.dataset.svAssign);
      if (x) call('/service/assign', { id: x.id, assigneeEmail: sel.value }, { okText: t('sv.ok.assign') });
    }

    function onDialogSubmit(event) {
      const form = event.target;
      event.preventDefault();
      const x = byId(st.id);
      if (form.matches('[data-sv-comment-form]') && x) {
        const text = form.elements.text.value.trim();
        if (text) call('/service/comment', { id: x.id, text }, { okText: t('sv.ok.comment') });
        return;
      }
      if (form.matches('[data-sv-stage-form]') && x) {
        const stage = form.dataset.svStageForm;
        const e = form.elements;
        const body = { id: x.id, stage, note: e.note.value.trim() };
        if (e.repair) body.repair = e.repair.checked;
        if (e.free) body.free = e.free.checked;
        if (stage === 'done' && e.km) {
          const works = (st.data.works || []).filter((w) => e[`w_${w}`]?.checked);
          const km = e.km.value.replace(/[\s,.]/g, '');
          if (km && !/^\d+$/.test(km)) { st.msg = { kind: 'error', text: t('sv.err.bad_km') }; paint(); return; }
          body.record = { km: km ? Number(km) : '', works, other: e.other.value.trim() };
        }
        call('/service/stage', body, { okText: t(`sv.ok.${stage}`, { no: no(x) }), close: stage !== 'work' });
        return;
      }
      if (form.matches('[data-sv-task-form]')) {
        const e = form.elements;
        const date = e.dueDate.value;
        const time = e.dueTime.value;
        const body = {
          title: e.title.value.trim(), details: e.details.value.trim(), priority: e.priority.value,
          assigneeEmail: e.assignee.value, vehicleId: e.vehicleId ? e.vehicleId.value : (x?.vehicleId || ''),
          due: date ? (time ? `${date}T${time}` : date) : ''
        };
        if (body.title.length < 3) { st.msg = { kind: 'error', text: t('sv.err.title_required') }; paint(); return; }
        if (x) body.id = x.id;
        call('/service/save', body, { okText: t(x ? 'sv.ok.saved' : 'sv.ok.created'), close: !x });
      }
    }

    /* ------------------------------------------------------------ Вкладка */

    function onClick(event) {
      const card = event.target.closest('[data-sv-card]');
      if (card) { open('card', card.dataset.svCard); return true; }
      if (event.target.closest('[data-sv-new]')) { open('new'); return true; }
      const kind = event.target.closest('[data-sv-kind]');
      if (kind) { st.kind = kind.dataset.svKind; ctx.rerender(); return true; }
      const mine = event.target.closest('[data-sv-mine]');
      if (mine) { st.mine = mine.dataset.svMine === '1'; ctx.rerender(); return true; }
      const view = event.target.closest('[data-sv-view]');
      if (view) {
        st.view = view.dataset.svView;
        try { localStorage.setItem(VIEW_KEY, st.view); } catch { /* приватный режим */ }
        ctx.rerender();
        return true;
      }
      if (event.target.closest('[data-sv-old]')) { st.showOld = true; ctx.rerender(); return true; }
      return false;
    }

    function onKey(event) {
      const card = event.key === 'Enter' && event.target.closest?.('[data-sv-card]');
      if (card) { open('card', card.dataset.svCard); return true; }
      return false;
    }

    return { load, render, onClick, onKey, newCount, openCard, openNew, hasData: () => Boolean(st.data) };
  }

  window.STAFF_SERVICE = { create };
})();
