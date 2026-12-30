/*
 * «＋ Операция» — кнопка на всех вкладках. По шагам: 1) что делаем (бронь, выдача, возврат…);
 * 2) с кем — техника (поиск по номеру или модели) и/или клиент (поиск в базе; нового —
 * вручную или с фото документов); 3) фото (камера телефона или файлы) и пара слов;
 * «Распознать» — ИИ заполняет поля этой операции, или «Заполнить вручную».
 * Человек проверяет и подтверждает.
 *
 * Операция — черновик на сервере (operations.js): фото с телефона сразу видны на
 * компьютере того же сотрудника; окно само подтягивает изменения с другого устройства.
 */
(function () {
  'use strict';

  const KINDS = ['booking', 'issue', 'return', 'swap', 'extend', 'service', 'expense', 'income', 'deposit_refund', 'payout'];
  const ICON = { booking: '🔖', issue: '🔑', return: '↩️', swap: '🔁', extend: '📅', service: '🔧', expense: '🧾', income: '💰', deposit_refund: '💵', payout: '👛' };
  const CATEGORIES = ['fuel', 'repair', 'wash', 'delivery', 'office', 'insurance', 'tax', 'ads', 'it', 'salary', 'overtime', 'owners', 'refunds', 'agents', 'loan', 'vehicles', 'personal', 'other'];
  const CURRENCIES = ['THB', 'USD', 'EUR', 'RUB', 'GBP'];
  const ACTIONS = ['to_repair', 'from_repair', 'maintenance', 'mileage'];
  // Работы ТО — как в сервисной книжке (care.js)
  const WORKS = ['oil', 'oil_filter', 'air_filter', 'brakes', 'tires', 'other'];
  const METHODS = ['cash', 'transfer', 'card'];
  // Как заплатит клиент при выдаче (наличные, перевод, USDT, карта) — только для брони, в кассу не идёт
  const CLIENT_PAY = ['cash', 'transfer', 'usdt', 'card'];
  // Как клиент получит технику: доставка или заберёт в офисе
  const HANDOVER = ['delivery', 'pickup'];
  // Зарплата и переработка — выплата сотруднику: выбрать кому, техника не нужна
  const STAFF_PAY = ['salary', 'overtime'];
  const POLL_MS = 4000;
  // Шаг «С кем»: vehicle — техника нужна / можно / нет; client: need — нужен (бронь), opt — можно (выдача),
  // find — клиент как способ найти технику (его аренда или договор); sort — какие машины в поиске сверху
  const SUBJECT = {
    booking: { vehicle: 'need', client: 'need', sort: 'free' },
    issue: { vehicle: 'need', client: 'opt', sort: 'free' },
    return: { vehicle: 'need', client: 'find', sort: 'rent', contract: true },
    swap: { vehicle: 'need', client: 'find', sort: 'rent', contract: true },
    extend: { vehicle: 'need', client: 'find', sort: 'rent', contract: true },
    deposit_refund: { vehicle: 'need', client: 'find', sort: 'rent', contract: true },
    income: { vehicle: 'opt', client: 'find', sort: 'rent', contract: true },
    service: { vehicle: 'need', client: null, sort: 'all' },
    expense: { vehicle: 'opt', client: null, sort: 'all' },
    payout: { vehicle: null, client: null }
  };
  const CLIENT_KEYS = ['clientId', 'clientName', 'clientPhone', 'clientPassport', 'clientNationality', 'clientLicense', 'clientAddress', 'clientRead'];
  const plateDigits = (p) => String(p || '').replace(/\D/g, '');

  function create(ctx) {
    const { api, t, esc } = ctx;
    const st = { open: false, view: 'list', drafts: [], allowed: [], payCats: [], draft: null, busy: null, msg: null, uploading: null, remote: false, done: null, bookQuote: null,
      vq: '', vstate: null, vKey: null, clientEdit: false, prepay: null, ppKey: null };
    let dlg = null;
    let quoteTimer = null;
    let ppTimer = null;
    let freeTimer = null;
    let saveTimer = null;
    let pollTimer = null;
    let noteTimer = null;

    // Язык интерфейса: на нём сервер и ИИ пишут предупреждения и описания
    const lang = () => (['en', 'ru', 'th'].includes(ctx.lang()) ? ctx.lang() : 'en');
    const dm = (iso) => (iso ? `${String(iso).slice(8, 10)}.${String(iso).slice(5, 7)}` : '');
    // Сегодня по Бангкоку (YYYY-MM-DD)
    const bkkToday = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    // Когда вернут: дата, по которой портал считает просрочку (с учётом продления), иначе — дата аренды
    const rentEnd = (car) => {
      const end = String(car?.until || car?.holder?.to || '').slice(0, 10);
      return /^\d{4}-\d{2}-\d{2}$/.test(end) ? end : null;
    };
    const vehicles = () => (ctx.vehicles() || []).filter((v) => v.id);
    // Агент вне офиса: бронь — только свободной техники (сначала даты, потом список), только свои клиенты
    const external = () => Boolean(ctx.external?.());
    const vName = (v) => [v.brand, v.model].filter(Boolean).join(' ') || v.clientModel || v.plate;
    // Ошибка ИИ — ещё и его ответ (по нему видно, что не так: фото, запрос, ключ)
    const aiDetail = (err) => (String(err?.code || '').startsWith('ai_') && err?.data?.detail ? ` ${t('dc.err.ai_detail')}: «${err.data.detail}»` : '');
    // «Это фото уже было при выдаче 05.12» — что за фото совпало (detail: «#2 · issue 05.12»)
    const sameText = (detail, short = false) => {
      const m = /(?:#(\d+) · )?(\w+) ([\d.]+)/.exec(String(detail || ''));
      if (!m) return '';
      const where = ['issue', 'return', 'group'].includes(m[2]) ? m[2] : 'card';
      const what = t(`op.${short ? 'sameShort' : 'same'}.${where}`, { date: m[3] });
      return m[1] ? `${t('op.photoN', { n: m[1] })}: ${what}` : what.charAt(0).toUpperCase() + what.slice(1);
    };
    const errText = (err) => {
      if (err?.code === 'photo_from_issue') return t('op.err.photo_from_issue', { what: sameText(err.data?.detail) || t('op.same.any') });
      const own = t(`op.err.${err?.code}`);
      if (own !== `op.err.${err?.code}`) return own;
      const dc = t(`dc.err.${err?.code}`);
      return (dc !== `dc.err.${err?.code}` ? dc : t('op.err.failed')) + aiDetail(err);
    };
    const allowed = () => st.allowed.length ? st.allowed : KINDS.filter((k) => ctx.mayOp(k));

    /* ------------------------------------------------------- Окно */

    function ensureDialog() {
      if (dlg) return dlg;
      dlg = document.createElement('dialog');
      dlg.id = 'op-dialog';
      dlg.className = 'sheet op-sheet';
      // Закрыли окно: начатое сохраняется; пустой черновик (выбрали только вид) — удаляется
      dlg.addEventListener('close', () => { st.open = false; stopPoll(); ctx.onContext?.(null); dropIfEmpty().finally(() => ctx.onClosed?.()); });
      dlg.addEventListener('click', onClick);
      dlg.addEventListener('change', onChange);
      dlg.addEventListener('input', onInput);
      // Enter в поиске техники — первая из списка
      dlg.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || !event.target.matches?.('[data-op-vq], [data-op-carq]')) return;
        event.preventDefault();
        dlg.querySelector(`${event.target.matches('[data-op-carq]') ? '[data-op-carlist] ' : ''}[data-op-vpick]`)?.click();
      });
      document.body.appendChild(dlg);
      return dlg;
    }

    async function open() {
      ensureDialog();
      st.open = true;
      st.msg = null;
      st.done = null;
      if (!dlg.open) dlg.showModal();
      await loadList();
      // Одна открытая (например, начатая на телефоне) — сразу она; несколько — список; нет — новая
      if (st.draft && st.drafts.some((d) => d.id === st.draft.id)) await openDraft(st.draft.id);
      else if (st.drafts.length === 1) await openDraft(st.drafts[0].id);
      else if (st.drafts.length > 1) { st.view = 'list'; noDraft(); }
      else { st.view = 'draft'; noDraft(); resetSubject(); }
      render();
    }

    async function loadList() {
      try {
        const r = await api('/op/drafts');
        st.drafts = r.drafts;
        st.allowed = r.allowed;
        st.ownRentals = r.ownRentals || null;
        st.payCats = r.payCats || st.payCats;
      } catch { /* список не нужен для новой операции */ }
    }

    /** Другой черновик — поиск и выбор в «С кем» с чистого листа */
    function resetSubject() { st.vq = ''; st.vstate = null; st.vKey = null; st.clientEdit = false; st.clientTried = false; st.clientDupe = null; st.carAsk = false; st.carTried = false; st.carQ = ''; st.note = null; }

    async function openDraft(id) {
      resetSubject();
      st.draft = (await api(`/op/draft?id=${id}`)).draft;
      st.view = 'draft';
      st.remote = false;
      startPoll();
    }

    function render() {
      if (!dlg) return;
      // Для «Игры»: какая операция открыта и с какой техникой (персонаж идёт к ней)
      const cf = st.open && st.view === 'draft' && !st.done ? st.draft?.form : null;
      ctx.onContext?.(st.open && st.view === 'draft' && !st.done ? { kind: cf?.kind || st.draft?.hint || null, vehicleId: cf?.vehicleId || null } : null);
      // Бронь: техника и даты известны — цена по «Прайсу» (один раз на каждую новую пару)
      const bf = st.view === 'draft' && !st.done ? st.draft?.form : null;
      if (bf?.kind === 'booking') {
        const key = `${bf.vehicleId}|${bf.bookFrom}|${bf.bookTo}|${comboOf(bf) ? comboOf(bf).map((x) => `${x.vehicleId || x.plate}:${x.from}`).join(',') : ''}`;
        if (key !== st.bookKey) { st.bookKey = key; st.bookQuote = null; st.bookFree = null; st.bookOthers = null; st.prepay = null; st.ppKey = ppKeyOf(bf); setTimeout(bookingQuote, 0); }
        // Предоплата по правилам: другая сумма или клиент — пересчитать (сезон и даты — в запросе цены)
        else if (bf.vehicleId && datesOk(bf) && ppKeyOf(bf) !== st.ppKey) { st.ppKey = ppKeyOf(bf); clearTimeout(ppTimer); ppTimer = setTimeout(loadPrepay, 0); }
        // Агент: даты уже есть, техники нет — список свободной на эти даты (один раз на пару дат)
        if (external() && !bf.vehicleId && datesOk(bf) && st.agFree?.key !== `${bf.bookFrom}|${bf.bookTo}`) setTimeout(loadAgentFree, 0);
      }
      // Техника выбрана, а что с ней (аренда, договор) ещё не знаем — подтянуть один раз
      const vf = st.view === 'draft' && !st.done ? st.draft?.form : null;
      if (vf?.vehicleId && !vstateOf(vf)) {
        const key = `${st.draft.id}|${vf.vehicleId}|${vf.contractId || 0}`;
        if (key !== st.vKey) { st.vKey = key; setTimeout(() => loadVState(vf.vehicleId, vf.contractId), 0); }
      }
      const body = st.view === 'list' ? listHtml() : st.done ? doneHtml() : draftHtml();
      dlg.innerHTML = `<div class="sheet__body op">
        <div class="sheet__head"><div><div class="muted">${esc(t('op.subtitle'))}</div><h2>＋ ${esc(t('op.title'))}</h2></div>
          <button type="button" class="icon-btn icon-btn--plain" data-op-close aria-label="${esc(t('vh.close'))}">×</button></div>
        ${st.msg ? `<p class="md-status is-${st.msg.kind === 'error' ? 'error' : 'ok'}" role="status">${esc(st.msg.text)}</p>` : ''}
        ${body}
      </div>`;
    }

    /* --------------------------------------------------- Список черновиков */

    function kindLabel(kind) { return kind && KINDS.includes(kind) ? `${ICON[kind]} ${t(`op.kind.${kind}`)}` : `❔ ${t('op.kind.none')}`; }

    function listHtml() {
      const rows = st.drafts.map((d) => `<button type="button" class="op-draft" data-op-draft="${d.id}">
        <span><b>${esc(kindLabel(d.form?.kind || d.proposal?.kind || d.hint))}</b> <span class="muted jr-small">${esc(ctx.dateTime(d.updatedAt))}</span></span>
        <span class="muted jr-small">📷 ${d.photos.length}${d.note ? ` · ${esc(d.note.slice(0, 40))}` : ''}${d.proposal ? ` · ✓ ${esc(t('op.recognized'))}` : ''}</span>
        ${d.expiresAt ? `<span class="muted jr-small">🕒 ${esc(t('op.expires', { when: ctx.dateTime(d.expiresAt) }))}</span>` : ''}
      </button>`).join('');
      return `<p class="muted jr-small">${esc(t('op.listHint'))}</p>
        <div class="op-drafts">${rows}</div>
        <button type="button" class="btn btn--primary" data-op-new>＋ ${esc(t('op.new'))}</button>`;
    }

    /* --------------------------------------------------------- Черновик */

    function draftHtml() {
      const d = st.draft;
      const hint = d?.hint || null;
      const kinds = allowed();
      const chips = kinds.map((k) => `<button type="button" class="chip" data-op-hint="${k}" aria-pressed="${hint === k}">${ICON[k]} ${esc(t(`op.kind.${k}`))}</button>`).join('');
      const p = d?.proposal;
      const f = d?.form || {};
      const busy = Boolean(st.busy);
      const head = `${st.drafts.length ? `<button type="button" class="link jr-small op-back" data-op-list>← ${esc(t('op.all'))} (${st.drafts.length})</button>` : ''}
        ${st.remote ? `<p class="op-remote">🔄 ${esc(t('op.remote'))} <button type="button" class="link" data-op-reload>${esc(t('op.reload'))}</button></p>` : ''}
        <section class="op-step"><h3 class="op-step__h">1. ${esc(t('op.step.what'))}</h3><div class="chips op-kinds" role="group">${chips}</div></section>`;
      const foot = d ? `<p class="op-foot"><button type="button" class="link jr-small dc-del" data-op-cancel>🗑 ${esc(t('op.cancel'))}</button>
          <span class="muted jr-small">🔒 ${esc(t('op.private'))}</span>
          ${d.filled && d.expiresAt ? `<span class="muted jr-small">🕒 ${esc(t('op.expires', { when: ctx.dateTime(d.expiresAt) }))}</span>` : ''}</p>` : '';
      // Сначала — что делаем; без этого дальше не идём
      if (!hint) return `${head}<p class="muted jr-small">⬆️ ${esc(t('op.pickKind'))}</p>${foot}`;
      const who = subjectHtml(hint, f);
      const ready = subjectReady(hint, f);
      // Возврат: фото, уже бывшее при выдаче, и фото, снятое до выдачи, — помечены прямо на миниатюре
      const photoFlag = (ph) => (ph.same ? `<figcaption class="op-photo-flag is-bad">⛔ ${esc(sameText(ph.same, true))}</figcaption>`
        : ph.old ? `<figcaption class="op-photo-flag">⚠ ${esc(t('op.photoOld', { date: ph.old.slice(8, 10) + '.' + ph.old.slice(5, 7) }))}</figcaption>` : '');
      const photos = (d?.photos || []).map((ph) => `<figure class="dc-thumb${ph.same ? ' is-same' : ''}"><img src="/api/staff/op/draft/photo?id=${d.id}&i=${ph.i}&k=${ph.key}" alt="" loading="lazy">
        <button type="button" class="icon-btn" data-op-photodel="${ph.i}" aria-label="${esc(t('dc.delete'))}">✕</button>${photoFlag(ph)}</figure>`).join('');
      const sameCount = (d?.photos || []).filter((ph) => ph.same).length;
      const oldCount = (d?.photos || []).filter((ph) => ph.old && !ph.same).length;
      const photoNote = sameCount ? `<p class="op-warn is-bad jr-small">⛔ ${esc(t('op.photosSame', { n: sameCount }))}</p>`
        : oldCount ? `<p class="op-warn jr-small">⚠ ${esc(t('op.photosOld', { n: oldCount }))}</p>` : '';
      return `${head}
        ${who ? `<section class="op-step"><h3 class="op-step__h">2. ${esc(t('op.step.who'))}</h3>${who}</section>` : ''}
        <section class="op-step"><h3 class="op-step__h">${who ? 3 : 2}. ${esc(t('op.step.photos'))}</h3>
          <div class="op-photos">
            ${photos ? `<div class="dc-thumbs">${photos}</div>${photoNote}` : `<p class="muted jr-small">${esc(t('op.photosHint'))}</p>`}
            <div class="dc-actions">
              <label class="btn btn--small${busy ? ' is-disabled' : ''}"><span>📷 ${esc(t('op.camera'))}</span><input type="file" accept="image/*" capture="environment" data-op-files hidden></label>
              <label class="btn btn--small${busy ? ' is-disabled' : ''}"><span>🖼 ${esc(t('op.gallery'))}</span><input type="file" accept="image/*" multiple data-op-files hidden></label>
              ${st.uploading ? `<span class="muted jr-small">⏳ ${esc(st.uploading)}</span>` : ''}
            </div>
          </div>
          <label class="field"><span>${esc(t('op.note'))}</span><textarea class="search op-note" rows="2" data-op-note placeholder="${esc(t('op.noteHint'))}">${esc(st.note ?? d?.note ?? '')}</textarea></label>
          <div class="dc-actions">
            <button type="button" class="btn btn--primary btn--small" data-op-run${busy || !ready || !(d?.photos?.length || (st.note ?? d?.note)) ? ' disabled' : ''}>🤖 ${esc(t('op.run'))}</button>
            ${hint !== 'issue' && !p ? `<button type="button" class="btn btn--small" data-op-manual${busy || !ready ? ' disabled' : ''}>✍️ ${esc(t('op.manual'))}</button>` : ''}
            ${hint === 'issue' && !p ? `<button type="button" class="btn btn--small" data-op-issue${busy || !ready ? ' disabled' : ''}>📄 ${esc(t('op.openContract'))}</button>` : ''}
          </div>
          <p class="muted jr-small" data-op-need${ready ? ' hidden' : ''}>⬆️ ${esc(t(needKey(hint, f)))}</p>
        </section>
        ${st.busy === 'ai' ? `<p class="dc-ai-busy">⏳ ${esc(t('dc.ai.busy'))}</p>` : ''}
        ${p ? proposalHtml(p) : ''}
        ${foot}`;
    }

    /* ------------------------------------------------------- Шаг «С кем» */

    /** Выбрано всё, без чего операцию не провести */
    const phoneOk = (v) => String(v || '').replace(/\D/g, '').length >= 6;
    // Клиент выбран: есть имя и телефон, карточка клиента закрыта («Готово»)
    const clientReady = (f) => Boolean(f?.clientName) && phoneOk(f?.clientPhone) && !st.clientEdit;
    function subjectReady(kind, f) {
      const s = SUBJECT[kind] || {};
      // Выдача: клиент необязателен, но начатую карточку нужно закончить
      return (s.vehicle !== 'need' || Boolean(f?.vehicleId)) && (s.client !== 'need' || clientReady(f)) && !(s.client === 'opt' && st.clientEdit);
    }
    function needKey(kind, f) {
      const s = SUBJECT[kind] || {};
      const noVehicle = s.vehicle === 'need' && !f?.vehicleId;
      const noClient = s.client === 'need' && !f?.clientName;
      if (noVehicle && noClient) return 'op.need.both';
      if (noClient) return 'op.need.client';
      if (st.clientEdit && (s.client === 'need' || s.client === 'opt')) return 'op.need.clientDone';
      if (s.client === 'need' && !phoneOk(f?.clientPhone)) return 'op.need.phone';
      return s.client === 'find' ? 'op.need.vehicleOrClient' : 'op.need.vehicle';
    }

    /** Что с выбранной техникой (аренда, бронь, договор): из распознанного или подтянутое отдельно */
    function vstateOf(f) {
      const p = st.draft?.proposal;
      if (p?.vehicle?.id && p.vehicle.id === f.vehicleId) return p;
      return st.vstate?.vehicle?.id === f.vehicleId ? st.vstate : null;
    }
    async function loadVState(id, contractId) {
      try {
        st.vstate = await api(`/op/vehicle?id=${id}&lang=${lang()}${contractId ? `&contractId=${contractId}` : ''}`);
        render();
      } catch { /* без подсказки */ }
    }

    function subjectHtml(kind, f) {
      const s = SUBJECT[kind] || {};
      const parts = [];
      if (s.vehicle) parts.push(vehicleBlock(kind, f));
      // Клиент: бронь и выдача — выбрать или добавить; аренда — клиент как поиск техники (пока она не выбрана)
      if (s.client === 'need' || s.client === 'opt') parts.push(clientBlock(kind, f));
      else if (s.client === 'find' && (f.clientName || !f.vehicleId)) parts.push(clientBlock(kind, f));
      return parts.join('');
    }

    const vIcon = (v) => (v?.type === 'car' ? '🚗' : '🛵');
    function vehicleBlock(kind, f) {
      if (!f.vehicleId && kind === 'booking' && external()) return agentPickHtml(f);
      const v = f.vehicleId ? vehicles().find((x) => x.id === f.vehicleId) : null;
      if (f.vehicleId) {
        const vs = vstateOf(f);
        const name = v ? `${vName(v)} · ${v.plate}` : vs?.vehicle ? `${vs.vehicle.model} · ${vs.vehicle.plate}` : `#${f.vehicleId}`;
        return `<div class="op-chosen" data-op-chosen="vehicle"><span>${vIcon(v)} <b>${esc(name)}</b></span>
            <button type="button" class="link jr-small" data-op-unpick="vehicle">${esc(t('op.change'))}</button></div>
          ${PARTS_KINDS.includes(kind) ? partsKnown(f.vehicleId) : ''}
          ${vs ? `${statusLine(vs)}${SUBJECT[kind]?.contract ? contractLine(vs, kind) : ''}` : ''}`;
      }
      return `<div class="op-vpick">
          <label class="field"><span>🔎 ${esc(t(SUBJECT[kind]?.vehicle === 'opt' ? 'op.vehicleOpt' : 'op.vehicle'))}</span>
            <input class="search" type="search" data-op-vq value="${esc(st.vq || '')}" placeholder="${esc(t('op.vehicleHint'))}" autocomplete="off" enterkeyhint="search"></label>
          <div class="pick-list" data-op-vlist>${vehicleItems(kind)}</div>
        </div>`;
    }

    /** Агент: даты брони → свободная на эти даты техника с ценой за период */
    function agentPickHtml(f) {
      const today = bkkToday();
      return `<div class="op-vpick op-agpick">
          <p class="muted jr-small">🤝 ${esc(t('op.ag.pickHint'))}</p>
          <div class="dc-grid">
            ${fld(`${t('op.bookFrom')} *`, inp('bookFrom', f.bookFrom, `type="date" min="${today}"`))}
            ${fld(`${t('op.bookTo')} *`, inp('bookTo', f.bookTo, `type="date" min="${today}"`))}
          </div>
          <div class="pick-list" data-op-aglist>${agentFreeItems(f)}</div>
        </div>`;
    }
    const datesOk = (f) => /^\d{4}-\d{2}-\d{2}$/.test(f?.bookFrom || '') && /^\d{4}-\d{2}-\d{2}$/.test(f?.bookTo || '') && f.bookTo >= f.bookFrom;
    function agentFreeItems(f) {
      if (!datesOk(f)) return `<p class="muted jr-small">${esc(t('op.ag.datesFirst'))}</p>`;
      const a = st.agFree;
      if (!a || a.key !== `${f.bookFrom}|${f.bookTo}`) return `<p class="muted jr-small">${esc(t('op.ag.loading'))}</p>`;
      if (a.error) return `<p class="muted jr-small">⚠️ ${esc(a.error)}</p>`;
      const combos = a.combos || [];
      if (!a.items.length && !combos.length) return `<p class="muted jr-small">${esc(t('op.ag.noneFree'))}</p>`;
      const free = a.items.length ? `<p class="muted jr-small">${esc(t('op.ag.freeCount', { n: a.items.length, days: a.days }))}</p>${a.items.map((x) => `<button type="button" class="pick-item" data-op-vpick="${x.vehicleId}">
          <span>${x.type === 'car' ? '🚗' : '🛵'} <b>${esc(x.model)}</b> <span class="muted">${esc(x.plate)}</span></span>
          <span class="pick-badges"><span class="pill pill--free">✓ ${x.total ? esc(ctx.money(x.total)) : esc(t('op.ag.noPrice'))}</span></span></button>`).join('')}`
        : `<p class="muted jr-small">${esc(t('op.ag.noneFree'))}</p>`;
      // Комбо: модель свободна часть срока — её дни и замена на остальные (привозим и забираем сами)
      const dm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
      const combo = combos.length ? `<p class="muted jr-small op-agcombo-head">🔀 ${esc(t('op.ag.comboHead', { n: combos.length }))}</p>${combos.map((c, i) => `<button type="button" class="pick-item op-agcombo" data-op-agcombo="${i}">
          <span>${c.type === 'car' ? '🚗' : '🛵'} <b>${esc(c.model)}</b> <span class="muted">${esc(t('op.ag.comboDays', { n: c.wantedDays, days: c.days }))}</span>
            <span class="op-agcombo__segs">${c.segments.map((x) => `${esc(x.from === x.to ? dm(x.from) : `${dm(x.from)}–${dm(x.to)}`)} ${esc(x.model)} · ${esc(x.plate)}`).join(' → ')}</span></span>
          <span class="pick-badges"><span class="pill">🔀 ${c.total ? esc(ctx.money(c.total)) : esc(t('op.ag.noPrice'))}</span></span></button>`).join('')}` : '';
      return free + combo;
    }
    async function loadAgentFree() {
      const f = st.draft?.form;
      if (!f || f.kind !== 'booking' || f.vehicleId || !datesOk(f)) { paintAgentFree(); return; }
      const key = `${f.bookFrom}|${f.bookTo}`;
      st.agFree = { key, items: [], days: 0, loading: true };
      paintAgentFree();
      try {
        const r = await api(`/op/free?from=${f.bookFrom}&to=${f.bookTo}`);
        if (st.agFree?.key === key) st.agFree = { key, items: r.items || [], combos: r.combos || [], days: r.days };
      } catch (err) {
        if (st.agFree?.key === key) st.agFree = { key, items: [], error: errText(err) };
      }
      paintAgentFree();
    }
    function paintAgentFree() {
      const box = dlg?.querySelector('[data-op-aglist]');
      if (box && st.draft?.form) box.innerHTML = agentFreeItems(st.draft.form);
    }

    /** Поиск техники: номер (цифры), модель или имя арендатора; для возврата и т. п. — сразу те, что в аренде */
    function vehicleItems(kind) {
      const q = String(st.vq || '').trim().toLowerCase();
      const digits = q.replace(/\D/g, '');
      const sort = SUBJECT[kind]?.sort || 'all';
      let list = vehicles().map((v) => ({ v, car: ctx.car?.(v.id) || null }));
      // Агент вне офиса принимает, продлевает и меняет технику только в своих арендах:
      // список — сразу его аренды (статус в календаре мог ещё не обновиться)
      const ownOnly = Boolean(st.ownRentals) && ['return', 'extend', 'swap'].includes(kind);
      if (ownOnly) {
        const own = new Set(st.ownRentals);
        list = list.filter(({ v }) => own.has(v.id));
      }
      if (q) {
        list = list.filter(({ v, car }) => (digits.length >= 2 && plateDigits(v.plate).includes(digits))
          || vName(v).toLowerCase().includes(q) || String(v.plate).toLowerCase().includes(q) || String(car?.renter?.name || '').toLowerCase().includes(q));
      } else if (ownOnly) {
        // уже только свои аренды
      } else if (sort === 'rent') {
        list = list.filter(({ car }) => car?.status === 'rent');
      } else {
        return '';
      }
      const rank = ({ car }) => (sort === 'rent' ? (car?.status === 'rent' ? 0 : 1) : sort === 'free' ? (car?.status === 'free' ? 0 : car?.status === 'service' ? 2 : 1) : 0);
      // Аренды — по сроку возврата: просроченные, сегодня, дальше по дате, без даты — в конце
      const today = bkkToday();
      const due = ({ car }) => {
        if (car?.status !== 'rent') return [3, ''];
        const end = rentEnd(car);
        if (car.overdue || (end && end < today)) return [0, end || ''];
        return end ? [1, end] : [2, ''];
      };
      const byDue = (a, b) => {
        if (sort !== 'rent') return 0;
        const [ga, da] = due(a); const [gb, db] = due(b);
        return ga - gb || (da < db ? -1 : da > db ? 1 : 0);
      };
      list.sort((a, b) => rank(a) - rank(b) || byDue(a, b) || vName(a.v).localeCompare(vName(b.v)));
      if (!list.length) return `<p class="muted jr-small">${esc(t('op.vehicleNone'))}</p>`;
      // Все аренды, а не первые 8: рамка прокручивается; сверху — сколько их и что можно искать по номеру
      const head = !q && sort === 'rent' ? `<p class="muted jr-small op-vcount">${esc(t('op.rentCount', { n: list.length }))}</p>` : '';
      return head + list.slice(0, 60).map(({ v, car }) => `<button type="button" class="pick-item" data-op-vpick="${v.id}">
          <span>${vIcon(v)} <b>${esc(vName(v))}</b> <span class="muted">${esc(v.plate)}</span></span>
          <span class="pick-badges">${carBadge(car)}</span></button>`).join('');
    }
    function carBadge(car) {
      if (!car) return '';
      const who = car.renter?.name ? ` · ${esc(car.renter.name)}` : '';
      if (car.status === 'rent') {
        const end = rentEnd(car);
        const today = bkkToday();
        const text = car.overdue || (end && end < today) ? (end ? t('op.st.overdue', { to: dm(end) }) : t('op.st.overdueNoDate'))
          : end === today ? t('op.st.today')
            : end ? t('op.st.rent', { to: dm(end) }) : t('op.st.rentNoDate');
        return `<span class="pill pill--rent">${esc(text)}${who}</span>`;
      }
      if (car.status === 'reserve' || car.holder?.kind === 'reserve') return `<span class="pill pill--reserve">${esc(t('op.st.reserve', { from: dm(car.holder?.from) }))}${who}</span>`;
      if (car.status === 'service') return `<span class="pill pill--service">${esc(t('op.st.service'))}</span>`;
      return `<span class="pill pill--free">✓ ${esc(t('op.st.free'))}</span>`;
    }

    // Что ИИ отметил «не уверен» → поле карточки клиента
    const CLIENT_UNSURE = { clientName: ['name'], clientPhone: ['phone'], clientPassport: ['passport'], clientNationality: ['nationality'], clientLicense: ['license', 'licenseCategories', 'licenseValidTo'] };
    const clientUnsure = (f, key) => ((CLIENT_UNSURE[key] || []).some((x) => (f.clientRead?.unsure || []).includes(x)) ? ' op-unsure' : '');

    function clientBlock(kind, f) {
      const s = SUBJECT[kind] || {};
      const canNew = s.client === 'need' || s.client === 'opt';
      const r = f.clientRead;
      const notes = `${r?.known ? `<p class="muted jr-small">✓ ${esc(t('op.client.known', { name: r.known.name }))}</p>` : ''}
        ${(r?.warnings || []).length ? `<ul class="dc-ai-warn">${r.warnings.map((w) => `<li>⚠️ ${esc(w)}</li>`).join('')}</ul>` : ''}`;
      if (f.clientName && !st.clientEdit) {
        // Телефон обязателен: у клиента из базы его может не быть — вписать здесь
        const askPhone = canNew && !phoneOk(f.clientPhone);
        return `<div class="op-chosen" data-op-chosen="client"><span>👤 <b>${esc(f.clientName)}</b>${f.clientPhone ? ` · ${esc(f.clientPhone)}` : ''}${f.clientPassport ? ` · 🛂 ${esc(f.clientPassport)}` : ''}
            <span class="pill${f.clientId ? ' pill--free' : ''}">${esc(t(f.clientId ? 'op.client.base' : 'op.client.new'))}</span></span>
            <span>${!f.clientId && canNew ? `<button type="button" class="link jr-small" data-op-clientedit aria-label="${esc(t('op.client.newTitle'))}">✏️</button> ` : ''}<button type="button" class="link jr-small" data-op-unpick="client">${esc(t('op.change'))}</button></span></div>
          ${askPhone ? fld(`📞 ${t('op.client.phoneNeed')}`, inp('clientPhone', f.clientPhone, 'type="tel" inputmode="tel" autocomplete="off" placeholder="+66 81 234 5678"', ' op-missing'), 'op-needphone') : ''}
          ${notes}`;
      }
      if (st.clientEdit && canNew) return clientCard(f, notes);
      const busy = Boolean(st.busy);
      const dis = busy ? ' is-disabled' : '';
      // Документ клиента: снять камерой или взять из галереи — ИИ прочитает и заполнит карточку
      const docBtns = `<label class="btn btn--small${dis}"><span>📷 ${esc(t('op.camera'))}</span><input type="file" accept="image/*" capture="environment" data-op-files data-op-then="client" hidden></label>
        <label class="btn btn--small${dis}"><span>🖼 ${esc(t('op.gallery'))}</span><input type="file" accept="image/*" multiple data-op-files data-op-then="client" hidden></label>
        ${st.draft?.photos?.length ? `<button type="button" class="btn btn--small" data-op-clientai${busy ? ' disabled' : ''}>🤖 ${esc(t('op.client.readAttached'))}</button>` : ''}`;
      return `${ctx.pick ? ctx.pick.clientBox('op-client', t(s.client === 'find' ? 'op.client.find' : 'pick.client')) : ''}
        ${canNew ? `<div class="dc-actions op-newclient"><span class="muted jr-small">${esc(t('op.client.notInBase'))}</span>
          <button type="button" class="btn btn--small" data-op-newclient${busy ? ' disabled' : ''}>✍️ ${esc(t('op.client.manual'))}</button></div>
          <div class="dc-actions op-newclient"><span class="muted jr-small">${esc(t('op.client.doc'))}</span>${docBtns}</div>` : ''}
        ${st.busy === 'client' ? `<p class="dc-ai-busy">⏳ ${esc(t('op.client.reading'))}</p>` : ''}`;
    }

    /** Карточка нового клиента: все поля, имя и телефон — обязательно; после ИИ — заполнена, всё можно поправить */
    function clientCard(f, notes) {
      // Красным — только обязательные: имя и телефон
      const miss = (key) => (st.clientTried && ((key === 'clientPhone' && !phoneOk(f[key])) || (key === 'clientName' && !String(f[key] || '').trim())) ? ' op-missing' : '');
      const field = (label, key, attrs = '', cls = '') => fld(label, inp(key, f[key], `autocomplete="off" ${attrs}`, `${clientUnsure(f, key)}${miss(key)}`), cls);
      const dupe = st.clientDupe;
      return `<div class="op-sub op-clientcard" data-op-newclientbox><b>👤 ${esc(t(f.clientRead ? 'op.client.checkTitle' : 'op.client.newTitle'))}</b>
          ${notes}
          <div class="dc-grid">
            ${field(`${t('op.clientName')} *`, 'clientName', '', 'dc-wide')}
            ${field(`${t('dc.phone')} *`, 'clientPhone', 'type="tel" inputmode="tel" placeholder="+66 81 234 5678"')}
            ${field(t('dc.passport'), 'clientPassport')}
            ${field(t('dc.nationality'), 'clientNationality')}
            ${field(t('dc.license'), 'clientLicense')}
            ${field(t('dc.address'), 'clientAddress', '', 'dc-wide')}
          </div>
          <p class="muted jr-small">* ${esc(t('op.client.required'))}</p>
          ${dupe ? `<div class="op-dupe" data-op-dupe><p>☝️ ${esc(t('op.client.dupe', { name: dupe.name, phone: dupe.phone }))}</p>
            <div class="dc-actions"><button type="button" class="btn btn--small btn--primary" data-op-dupeuse>${esc(t('op.client.dupeUse'))}</button>
            <button type="button" class="btn btn--small" data-op-dupenew>${esc(t('op.client.dupeNew'))}</button></div></div>`
          : `<div class="dc-actions"><button type="button" class="btn btn--small btn--primary" data-op-clientdone${st.busy ? ' disabled' : ''}>✓ ${esc(t('op.client.done'))}</button>
            <button type="button" class="link jr-small" data-op-clientcancel>${esc(t('op.client.cancel'))}</button></div>`}
        </div>`;
    }

    /** «Готово» в карточке: имя и телефон есть; телефон уже в базе — спросить, тот ли это клиент */
    async function clientDone() {
      const f = st.draft?.form || {};
      st.clientTried = true;
      if (!String(f.clientName || '').trim()) { st.msg = { kind: 'error', text: t('op.client.nameFirst') }; render(); dlg.querySelector('[data-op-f="clientName"]')?.focus(); return; }
      if (!phoneOk(f.clientPhone)) { st.msg = { kind: 'error', text: t('op.client.phoneFirst') }; render(); dlg.querySelector('[data-op-newclientbox] [data-op-f="clientPhone"]')?.focus(); return; }
      st.msg = null;
      if (!f.clientId) {
        const tail = String(f.clientPhone).replace(/\D/g, '').slice(-8);
        try {
          const items = (await api(`/clients/pick?q=${tail}`)).items || [];
          const same = items.find((x) => x.clientId && String(x.phone || '').replace(/\D/g, '').slice(-8) === tail);
          if (same) { st.clientDupe = same; render(); return; }
        } catch { /* без проверки — как новый */ }
      }
      closeClientCard();
    }
    function closeClientCard() {
      st.clientEdit = false; st.clientTried = false; st.clientDupe = null; st.msg = null;
      st.dirty = true; flushSave(); render();
    }

    function proposalHtml(p) {
      const f = st.draft.form || {};
      const kind = f.kind || p.kind;
      const head = `${p.manual ? '' : `<p class="op-ai">🤖 ${esc(t('op.aiSays', { kind: t(`op.kind.${kind}`) }))}${p.model ? ` <span class="muted jr-small">${esc(String(p.usd ?? ''))} $</span>` : ''}</p>`}
        ${(p.warnings || []).length ? `<ul class="dc-ai-warn">${p.warnings.map((w) => `<li>⚠️ ${esc(w)}</li>`).join('')}</ul>` : ''}`;
      if (kind === 'unknown' || !KINDS.includes(kind)) return `${head}<p class="warn">${esc(t('op.unknown'))}</p>`;
      if (!allowed().includes(kind)) return `${head}<p class="warn">${esc(t('op.notAllowed'))}</p>`;
      if (kind === 'issue') return `${head}${issueHtml(p)}`;
      const FORMS = { booking: bookingHtml, return: returnHtml, swap: swapHtml, extend: extendHtml, service: serviceHtml, expense: expenseHtml, income: incomeHtml, deposit_refund: refundHtml, payout: payoutHtml };
      const form = FORMS[kind](p, f);
      // Машина операции — плашка уже в шаге «С кем»; при замене — ещё новая машина
      const known = kind === 'swap' ? partsKnown(f.newVehicleId) : '';
      return `${head}${known}<form class="op-form" data-op-form data-nodraft novalidate>${form}
        <div class="dc-actions"><button type="submit" class="btn btn--primary"${st.busy || !subjectReady(st.draft.hint || kind, f) ? ' disabled' : ''}>✓ ${esc(t('op.confirm'))}</button></div></form>`;
    }

    /**
     * 🛒 У машины уже заказаны запчасти (вкладка «Сервис»): при выдаче, возврате и замене — плашка сразу,
     * как выбрали машину, чтобы известную нехватку детали не записали клиенту как новое повреждение
     */
    const PARTS_KINDS = ['issue', 'return', 'swap'];
    function partsKnown(vehicleId) {
      const car = vehicleId && ctx.car ? ctx.car(vehicleId) : null;
      const list = car?.parts || [];
      if (!list.length) return '';
      const what = list.map((o) => (o.items || []).map((i) => i.name).join(', ') || o.title).join('; ');
      return `<p class="op-parts">🛒 ${esc(t('op.partsKnown', { plate: car.plate || '', what }))}</p>`;
    }

    const unsure = (name) => (st.draft?.proposal?.unsure || []).includes(name) ? ' op-unsure' : '';
    const fld = (label, control, cls = '') => `<label class="field ${cls}"><span>${esc(label)}</span>${control}</label>`;
    const inp = (path, value, attrs = '', u = '') => `<input class="search${u}" data-op-f="${path}" value="${esc(value ?? '')}" ${attrs}>`;
    const fuelSel = (path, value) => `<select class="search" data-op-f="${path}"><option value="">—</option>${Array.from({ length: 9 }, (_, i) => `<option value="${i}"${String(value) === String(i) ? ' selected' : ''}>${i}/8</option>`).join('')}</select>`;

    function vehicleSel(path, selected, freeFirst = false) {
      const list = vehicles().slice().sort((a, b) => vName(a).localeCompare(vName(b)));
      const free = freeFirst && ctx.freeToday ? new Set(ctx.freeToday().map((x) => x.vehicleId)) : null;
      if (free) list.sort((a, b) => Number(free.has(b.id)) - Number(free.has(a.id)));
      return `<select class="search" data-op-f="${path}" data-op-vehicle><option value="">${esc(t('dc.pickVehicle'))}</option>
        ${list.map((v) => `<option value="${v.id}"${String(v.id) === String(selected) ? ' selected' : ''}>${esc(vName(v))} · ${esc(v.plate)}${free ? (free.has(v.id) ? ' ✓' : ` · ${t('op.busyNow')}`) : ''}</option>`).join('')}</select>`;
    }

    function contractLine(p, kind) {
      const c = p.contract;
      if (!st.draft.form?.vehicleId) return '';
      // Продление аренды без договора: меняется дата возврата и пишется оплата, а не «только статус»
      if (!c) return `<p class="muted jr-small">📄 ${esc(t(kind === 'extend' && p.holder?.kind === 'rent' ? 'op.noContractRent' : 'op.noContract'))}</p>`;
      return `<p class="op-contract">📄 <b>${esc(c.number)}</b> · ${esc(c.name || '—')}${c.phone ? ` · ${esc(c.phone)}` : ''} · ${esc(dm(c.from))}–${esc(dm(c.to))}${c.deposit ? ` · ${esc(t('op.deposit'))} ${esc(ctx.money(c.deposit))}` : ''}</p>`;
    }
    function statusLine(p) {
      if (!p.holder) return '';
      const key = p.holder.kind === 'rent' ? (p.holder.to ? 'op.inRent' : 'op.inRentNoDate') : 'op.booked';
      return `<p class="muted jr-small">${p.holder.kind === 'rent' ? '🔴' : '🟠'} ${esc(t(key, { to: dm(p.holder.to), from: dm(p.holder.from), name: p.renter?.name || '' }))}</p>`;
    }

    function moneyRows(path, list, label) {
      const rows = (list || []).map((x, i) => `<div class="op-row">
        ${inp(`${path}.${i}.text`, x.text, `placeholder="${esc(label)}"`)}${inp(`${path}.${i}.thb`, x.thb || '', 'inputmode="numeric" placeholder="฿"')}
        <button type="button" class="icon-btn icon-btn--plain" data-op-rowdel="${path}.${i}" aria-label="${esc(t('dc.delete'))}">✕</button></div>`).join('');
      return `${rows}<button type="button" class="link jr-small" data-op-rowadd="${path}">＋ ${esc(label)}</button>`;
    }

    // Статьи платежей из «Настроек» — на языке портала; скрытая видна, только если уже выбрана
    const catName = (c) => c[lang()] || c.en || c.ru || c.key;
    const catSel = (path, value, use) => `<select class="search" data-op-f="${path}"><option value="">—</option>${(st.payCats || [])
      .filter((c) => c.key === value || (!c.off && !(use === 'charge' && c.key === 'deposit')))
      .map((c) => `<option value="${esc(c.key)}"${c.key === value ? ' selected' : ''}>${esc(catName(c))}</option>`).join('')}</select>`;

    /** Удержания из залога и доплата клиента: статья и сумма обязательны, у доплаты — ещё способ оплаты */
    function chargeRows(path, list, label, withMethod) {
      const rows = (list || []).map((x, i) => `<div class="op-row op-row--charge">
        ${catSel(`${path}.${i}.cat`, x.cat, 'charge')}${inp(`${path}.${i}.thb`, x.thb || '', 'inputmode="numeric" placeholder="฿"')}
        <button type="button" class="icon-btn icon-btn--plain" data-op-rowdel="${path}.${i}" aria-label="${esc(t('dc.delete'))}">✕</button>
        <span class="op-row__wide${withMethod ? ' op-row__pair' : ''}">${withMethod ? paySel(`${path}.${i}.method`, x.method) : ''}${inp(`${path}.${i}.text`, x.text, `placeholder="${esc(t('op.comment'))}"`)}</span></div>`).join('');
      return `${rows}<button type="button" class="link jr-small" data-op-rowadd="${path}">＋ ${esc(label)}</button>`;
    }

    // Залог по договору: сумма, валюта, как оставили — форма возврата подставляет их сама
    const CUR_SYM = { THB: '฿', USD: '$', USDT: '₮', RUB: '₽', EUR: '€' };
    const depCur = (p) => p?.contract?.depositCur || 'THB';
    const refundCurOf = (p, f) => f.refundCur || depCur(p);
    const curMoney = (n, cur) => (cur === 'THB' ? ctx.money(n) : `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(n)} ${CUR_SYM[cur] || cur}`);
    const keptSum = (f) => (f.deductions || []).reduce((s, x) => s + (Number(String(x.thb || '').replace(/\D/g, '')) || 0), 0);
    /** Сколько вернуть: залог в ฿ — минус удержания; в другой валюте — полностью; другая валюта, чем в договоре, — не угадываем */
    function autoRefund(p, f) {
      const dep = Number(p?.contract?.deposit) || 0;
      const cur = refundCurOf(p, f);
      if (!dep || cur !== depCur(p)) return '';
      return String(cur === 'THB' ? Math.max(0, dep - keptSum(f)) : dep);
    }
    /** Удержания в ฿ из залога в другой валюте не берём: их клиент платит отдельно — переносим в «Доплату клиента» */
    function moveDeductions(f) {
      if (f.kind !== 'return' || !(f.deductions || []).length) return;
      f.extras = [...(f.extras || []), ...f.deductions.map((x) => ({ cat: x.cat || '', thb: x.thb || '', method: '', text: x.text || '' }))];
      f.deductions = [];
    }
    /** Договор из отчёта группы с залогом «на выбор» (20 000 ฿ или 600 $): выбранный — как залог договора */
    function applyDepChoice(p, f) {
      const c = p?.contract, ch = f.depChoice;
      if (!c?.depositOptions?.length || !ch || ch.for !== c.id) return;
      c.deposit = ch.amount;
      c.depositCur = ch.cur;
    }
    /** Договор выбран: залог, валюта и способ — в форму (один раз; что уже ввели — не трогаем) */
    function prefillRefund(p, f) {
      applyDepChoice(p, f);
      const c = p?.contract;
      if (c?.id && Number(c.deposit) > 0 && f.refundFor !== c.id) {
        // Выбрали другую технику (другой договор) — всё по новому договору
        const switched = Boolean(f.refundFor);
        f.refundFor = c.id;
        if (switched || !f.refundCur) f.refundCur = depCur(p);
        if (switched || !f.refundPay) f.refundPay = c.depositMethod === 'transfer' ? 'transfer' : 'cash';
        if (switched || f.refundAmount === undefined || f.refundAmount === null || f.refundAmount === '') f.refundAuto = true;
        st.dirty = true;
      }
      if (refundCurOf(p, f) !== 'THB') moveDeductions(f);
      if (f.refundAuto) f.refundAmount = autoRefund(p, f);
    }
    /** Удержания поменялись — сумма возврата следом (пока её не правили руками) */
    function syncRefund() {
      const f = st.draft?.form;
      if (!f?.refundAuto) return;
      f.refundAmount = autoRefund(st.draft.proposal, f);
      const el = dlg?.querySelector('[data-op-f="refundAmount"]');
      if (el) el.value = f.refundAmount;
    }

    /** «Залог по договору: 300 $ наличными — вернуть полностью» / «… 5 000 ฿ · удержано 430 → вернуть 4 570» */
    function depositText(p, f) {
      const dep = Number(p?.contract?.deposit) || 0;
      if (!dep) return '';
      const cur = depCur(p);
      const how = ['cash', 'transfer'].includes(p.contract.depositMethod) ? ` ${t(`op.depHow.${p.contract.depositMethod}`)}` : '';
      const head = t('op.depContract', { deposit: `${curMoney(dep, cur)}${how}` });
      if (cur !== 'THB') return `${head} — ${t('op.depFull')}`;
      const kept = keptSum(f);
      return kept ? `${head} · ${t('op.depRest', { kept: ctx.money(kept), rest: ctx.money(Math.max(0, dep - kept)) })}` : head;
    }
    /** Удержания: залог в ฿ — строки; в другой валюте — пояснение (строки — только чтобы убрать уже внесённые) */
    function deductionsHtml(p, f, note) {
      const foreign = refundCurOf(p, f) !== 'THB';
      const rows = !foreign || (f.deductions || []).length ? chargeRows('deductions', f.deductions, t('op.deduction')) : '';
      return `<div class="op-sub"><b>${esc(t('op.deductions'))}</b>${foreign ? `<span class="muted jr-small">${esc(t(note, { cur: CUR_SYM[refundCurOf(p, f)] || '' }))}</span>` : ''}${rows}</div>`;
    }
    function depositInfo() {
      const box = dlg?.querySelector('[data-op-depinfo]');
      if (box && st.draft) box.textContent = depositText(st.draft.proposal, st.draft.form || {});
    }
    /** Залог из отчёта группы: «на выбор» — кнопками, составной («500 $ + 164 ฿») — подсказкой */
    function depositGroup(p, f) {
      const c = p?.contract;
      if (!c) return '';
      const opts = (c.depositOptions || []).map((o, i) => {
        const on = Number(c.deposit) === Number(o.amount) && c.depositCur === o.cur;
        return `<button type="button" class="chip" aria-pressed="${on}" data-op-depopt="${i}">${esc(curMoney(o.amount, o.cur))}</button>`;
      }).join('');
      return `${opts ? `<div class="op-sub"><span class="muted jr-small">${esc(t('op.depFromGroup'))}</span><div class="chips">${opts}</div></div>` : ''}${c.depositNote
        ? `<p class="muted jr-small">${esc(t('op.depGroupNote'))}: ${esc(c.depositNote)}</p>` : ''}`;
    }
    const depositBox = (p, f) => `${depositGroup(p, f)}<p class="muted jr-small op-depinfo" data-op-depinfo>${esc(depositText(p, f))}</p>`;

    // Кто вёз: курьер, который сам доставил или забрал технику, — Диспетчер засчитает поездку ему
    const courierSel = (f) => ((st.couriers || []).length ? fld(`🛵 ${t('op.courier')}`, `<select class="search" data-op-f="courierId"><option value="">${esc(t('op.courierNone'))}</option>${st.couriers
      .map((x) => `<option value="${x.id}"${String(f.courierId || '') === String(x.id) ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`, 'dc-wide') : '');

    /**
     * «Где вернули»: офис, стоянка из списка или адрес клиента — строка «Location» в группу;
     * офис и стоянка — ещё и место техники в карточке (адрес место не меняет)
     */
    function returnPlaceFld(f) {
      const w = f.returnWhere || '';
      const parks = (ctx.parkings?.() || []).filter((x) => !x.archived);
      const kinds = ['', 'office', ...(parks.length ? ['parking'] : []), 'address'];
      const sel = fld(`📍 ${t('op.returnWhere')}`, `<select class="search" data-op-f="returnWhere" data-op-rerender>${kinds
        .map((k) => `<option value="${k}"${w === k ? ' selected' : ''}>${k ? esc(t(`op.where.${k}`)) : '—'}</option>`).join('')}</select>`);
      if (w === 'parking') {
        return sel + fld(`${t('op.where.parking')} *`, `<select class="search" data-op-f="returnParking" required><option value="">—</option>${parks
          .map((x) => `<option value="${x.id}"${String(f.returnParking || '') === String(x.id) ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`);
      }
      if (w === 'address') return sel + fld(`${t('op.where.address')} *`, inp('returnAddress', f.returnAddress, 'maxlength="160" required'));
      return sel;
    }

    function returnHtml(p, f) {
      prefillRefund(p, f);
      const eq = (p.contract?.equipment || []).map((e, i) => e.given ? `<label class="mk-check"><input type="checkbox" data-op-f="equipment.${i}"${f.equipment?.[i] !== false ? ' checked' : ''}> ${esc(e.label)}</label>` : '').join('');
      return `<div class="dc-grid">
          ${fld(t('op.at'), inp('at', f.at, 'type="datetime-local"'), 'dc-span2')}
          ${returnPlaceFld(f)}
          ${fld(t('dc.mileage'), inp('mileage', f.mileage, 'inputmode="numeric"', unsure('mileage')))}${fld(t('dc.fuel'), fuelSel('fuel', f.fuel))}
          ${courierSel(f)}
        </div>
        ${eq ? `<div class="op-sub"><b>${esc(t('op.equipment'))}</b><div class="dc-eq">${eq}</div></div>` : ''}
        <div class="op-sub"><b>${esc(t('op.damages'))}</b>${moneyRows('damages', f.damages, t('op.damage'))}</div>
        ${deductionsHtml(p, f, 'op.depForeignNote')}
        <div class="op-sub"><b>${esc(t('op.extras'))}</b><span class="muted jr-small">${esc(t('op.extrasHint'))}</span>${chargeRows('extras', f.extras, t('op.extra'), true)}</div>
        ${refundFields(f, p)}${depositBox(p, f)}`;
    }

    const paySel = (path, value) => `<select class="search" data-op-f="${path}"><option value="">—</option>${METHODS.map((m) => `<option value="${m}"${value === m ? ' selected' : ''}>${esc(t(`op.pay.${m}`))}</option>`).join('')}</select>`;
    /** Возврат залога: сумма, валюта (как в договоре — подставлена) и способ */
    const refundFields = (f, p) => {
      const cur = refundCurOf(p, f);
      return `<div class="dc-grid">${fld(t('op.refundAmount'), inp('refundAmount', f.refundAmount, `inputmode="decimal" placeholder="${CUR_SYM[cur] || ''}"`))}
        ${fld(t('op.refundCur'), `<select class="search" data-op-f="refundCur">${DEP_CURS.map((c) => `<option value="${c}"${cur === c ? ' selected' : ''}>${DEP_LABEL[c]}</option>`).join('')}</select>`)}
        ${fld(t('op.method'), paySel('refundPay', f.refundPay))}</div>`;
    };

    /** Продление: новая дата возврата, сутки, доплата — сразу видно, сколько */
    function extendHtml(p, f) {
      // Конец аренды: по договору, а если договора в портале нет — по самой аренде
      const end = p.contract?.to ? String(p.contract.to).slice(0, 10) : p.holder?.kind === 'rent' && p.holder.to ? String(p.holder.to).slice(0, 10) : '';
      const days = end && /^\d{4}-\d{2}-\d{2}$/.test(f.newTo || '') ? Math.round((Date.parse(`${f.newTo}T00:00:00Z`) - Date.parse(`${end}T00:00:00Z`)) / 86400000) : null;
      const auto = days > 0 && Number(f.perDay) > 0 ? days * Number(f.perDay) : null;
      return `<div class="dc-grid">
          ${fld(t('op.newTo'), inp('newTo', f.newTo, `type="date"${end ? ` min="${end}"` : ''}`, unsure('to')))}
          ${fld(t('dc.perDay'), inp('perDay', f.perDay, 'inputmode="numeric"'))}
          ${fld(t('op.extraPrice'), inp('extraPrice', f.extraPrice ?? '', `inputmode="numeric" placeholder="${auto ? esc(ctx.money(auto)) : '฿'}"`))}
        </div>
        <p class="muted jr-small" data-op-extinfo>${days > 0 ? esc(t('op.extInfo', { days, sum: auto ? ctx.money(auto) : '—' })) : esc(t('op.extHint'))}</p>
        <div class="dc-grid">${fld(t('op.paidNow'), inp('paid', f.paid, 'inputmode="numeric" placeholder="฿"'))}${fld(t('op.method'), paySel('payMethod', f.payMethod))}</div>`;
    }


    /**
     * Бронь: даты, цена, залог, как заплатит клиент, как получит технику (доставка — цена, время, адрес),
     * предоплата и что ещё к брони. Техника и клиент — в шаге «С кем». Многое уже подставлено из заявки
     * и «Прайса» — менеджер правит или оставляет; «*» — обязательно
     */
    function bookingHtml(p, f) {
      const today = bkkToday();
      const req = (label) => `${label} *`;
      const miss = (path) => (st.bookTried && bookEmpty(f, path) ? ' op-missing' : '');
      const sel = (path, opts, label) => `<select class="search${miss(path)}" data-op-f="${path}" data-op-rerender><option value="">—</option>${opts.map((v) => `<option value="${v}"${f[path] === v ? ' selected' : ''}>${esc(label(v))}</option>`).join('')}</select>`;
      const delivery = f.handover === 'delivery';
      const ret = f.returnPickup === 'yes';
      return `<div class="dc-grid">
          ${fld(req(t('op.bookFrom')), inp('bookFrom', f.bookFrom, `type="date" min="${today}"`, unsure('from')))}
          ${fld(req(t('op.bookTo')), inp('bookTo', f.bookTo, `type="date" min="${today}"`, unsure('to')))}
        </div>
        ${comboOf(f) ? `<div data-op-combo>${comboHtml(f)}</div>` : ''}
        <div class="dc-grid">
          ${fld(t('dc.perDay'), inp('perDay', f.perDay, 'inputmode="numeric" placeholder="฿"'))}
          ${fld(req(t('op.total')), inp('total', f.total, 'inputmode="numeric" placeholder="฿"', miss('total')))}
        </div>
        ${external() ? `<div data-op-agdisc>${agentDiscHtml(f)}</div>` : ''}
        <div class="dc-grid">
          ${fld(req(t('op.bkDeposit')), inp('deposit', f.deposit, `inputmode="numeric" placeholder="${esc(t('op.bkDepositPh'))}"`, miss('deposit')))}
          ${fld(t('op.bkDepositCur'), `<select class="search" data-op-f="depositCur">${DEP_CURS.map((c) => `<option value="${c}"${(f.depositCur || 'THB') === c ? ' selected' : ''}>${DEP_LABEL[c]}</option>`).join('')}</select>`)}
          ${fld(req(t('op.bkClientPay')), sel('clientPay', CLIENT_PAY, (m) => t(`op.cpay.${m}`)))}
        </div>
        <div class="op-sub"><b>${esc(t('op.bkHandover'))}</b>
          <div class="dc-grid">
            ${fld(req(t('op.bkHandoverHow')), sel('handover', HANDOVER, (h) => t(`op.handover.${h}`)))}
            ${delivery ? fld(req(t('op.bkDeliveryFee')), inp('deliveryFee', f.deliveryFee, 'inputmode="numeric" placeholder="฿"', miss('deliveryFee'))) : ''}
            ${f.handover ? fld(delivery ? req(`🕒 ${t('op.deliveryTimeOnly')}`) : `🕒 ${t('op.pickupTime')}`, inp('deliveryTime', f.deliveryTime, 'type="time" step="900"', delivery ? miss('deliveryTime') : '')) : ''}
            ${delivery ? fld(req(`📍 ${t('op.deliveryAddress')}`), inp('deliveryAddress', f.deliveryAddress, `maxlength="300" placeholder="${esc(t('op.deliveryAddressPh'))}"`, miss('deliveryAddress')), 'dc-wide') : ''}
          </div>
          ${delivery ? `<p class="muted jr-small" data-op-feehint>${esc(feeHint(f))}</p>` : ''}
        </div>
        <div class="op-sub"><b>🔙 ${esc(t('op.retPickup'))}</b>
          <div class="dc-grid">
            ${fld(t('op.retPickupQ'), `<select class="search" data-op-f="returnPickup" data-op-rerender>${['', 'yes'].map((v) => `<option value="${v}"${(f.returnPickup || '') === v ? ' selected' : ''}>${esc(t(v ? 'op.retPickupYes' : 'op.retPickupNo'))}</option>`).join('')}</select>`)}
            ${ret ? fld(req(`🕒 ${t('op.retTime')}`), inp('returnTime', f.returnTime, 'type="time" step="900"', miss('returnTime'))) : ''}
            ${ret ? fld(req(t('op.retFee')), inp('returnFee', f.returnFee, 'inputmode="numeric" placeholder="฿"', miss('returnFee'))) : ''}
          </div>
          ${ret ? `<p class="muted jr-small" data-op-rethint>${esc(retHint(f))}</p>` : ''}
        </div>
        <div class="dc-grid">
          ${fld(req(t('op.prepaid')), inp('paid', f.paid, 'inputmode="numeric" placeholder="฿"', miss('paid')))}
          ${amount(f.paid) > 0 ? fld(t('op.method'), paySel('payMethod', f.payMethod)) : ''}
        </div>
        <p class="muted jr-small">${esc(t('op.prepaidHint'))}</p>
        <div class="chips"><button type="button" class="chip${onsite(f) ? ' active' : ''}" data-op-onsite>💵 ${esc(t('op.pp.onsite'))}</button></div>
        <div data-op-prepay>${prepayHtml(f)}</div>
        ${bookingExtrasHtml(f)}
        <div data-op-bookinfo>${bookInfoHtml(f)}</div>
        ${fld(t('op.bookNote'), inp('note', f.note))}`;
    }
    /** Куски брони-комбо из формы (2–3 машины подряд) или null */
    function comboOf(f) {
      return Array.isArray(f?.combo) && f.combo.length >= 2 ? f.combo : null;
    }
    /**
     * Бронь-комбо (решение владельца 22.12): нужная модель на свободные дни, замена на остальные.
     * Каждая машина — по своему прайсу, замены бесплатные (привозим и забираем сами); залог — самый большой.
     * Даты или машина брони не совпали с кусками — предупреждение и «Убрать комбо»
     */
    function comboHtml(f) {
      const segs = st.bookQuote?.combo || comboOf(f);
      const dm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
      const first = comboOf(f)[0];
      const last = comboOf(f)[comboOf(f).length - 1];
      const off = first.from !== f.bookFrom || last.to !== f.bookTo || String(first.vehicleId || '') !== String(f.vehicleId || '');
      const rows = segs.map((x, i) => `<li>${i + 1}) <b>${esc(dm(x.from))}–${esc(dm(x.to))}</b> · ${esc(x.model || '')}${x.plate ? ` · ${esc(x.plate)}` : ''}${x.total ? ` · ${esc(t('op.combo.sum', { days: x.days, perDay: ctx.money(x.perDay), sum: ctx.money(x.total) }))}` : ''}${x.free === false ? ` <b class="op-agp-err">⛔ ${esc(t('op.combo.busy'))}</b>` : ''}</li>`).join('');
      return `<div class="op-sub op-combo"><b>🔀 ${esc(t('op.combo.title'))}</b>
        <ul class="jr-small">${rows}</ul>
        <p class="muted jr-small">${esc(t('op.combo.hint', { n: segs.length - 1 }))}</p>
        ${off ? `<p class="op-agp-err">⚠ ${esc(t('op.combo.off'))}</p>` : ''}
        <div class="chips"><button type="button" class="chip" data-op-combo-off>✖ ${esc(t('op.combo.remove'))}</button></div></div>`;
    }
    /**
     * Агент: занята ли техника на даты и скидка от прайса — сумма ниже прайса требует причины;
     * больше порога агента — бронь встанет, а скидку одобрит владелец или админ
     */
    function agentDiscHtml(f) {
      const parts = [];
      if (st.bookFree === false) parts.push(`<ul class="dc-ai-warn"><li>⛔ ${esc(t('op.ag.busy'))}</li></ul>`);
      const base = st.bookQuote?.total || 0;
      const total = amount(f.total);
      const ag = st.agentInfo;
      // Комиссия агента: % от аренды или «Своя цена» (не ниже прайса, ему — цена минус доля компании)
      if (ag?.ownPrice && base) {
        const own = f.agentPriceMode === 'own';
        const pct = Number(ag.percent) || 0;
        const share = Math.round((base * (100 - pct)) / 100);
        parts.push(`<div class="op-sub op-agprice"><b>🤝 ${esc(t('op.agp.title'))}</b>
          <div class="chips">
            <button type="button" class="chip${own ? '' : ' active'}" data-op-agm="pct">💯 ${esc(t('op.agp.pct', { pct }))}</button>
            <button type="button" class="chip${own ? ' active' : ''}" data-op-agm="own">✏️ ${esc(t('op.agp.own'))}</button>
          </div>
          ${own ? `<p class="jr-small">${esc(t('op.agp.split', { list: ctx.money(base), pct: 100 - pct, share: ctx.money(share) }))}</p>
            ${String(f.total ?? '').trim() !== '' && total < base
              ? `<p class="op-agp-err">⛔ ${esc(t('op.agp.below', { list: ctx.money(base) }))}</p>`
              : `<p class="jr-small">💰 <b>${esc(t('op.agp.you', { sum: ctx.money(Math.max(0, total - share)) }))}</b></p>`}`
            : `<p class="muted jr-small">${esc(t('op.agp.pctHint', { pct, sum: ctx.money(Math.round(((total || base) * pct) / 100)) }))}</p>`}
        </div>`);
        if (own) return parts.join('');
      }
      if (base && String(f.total ?? '').trim() !== '' && total < base) {
        const pct = Math.round(((base - total) / base) * 1000) / 10;
        const reasons = [...(ag?.reasons || []), ag?.other || 'Другое'];
        const other = f.discountReason && f.discountReason === (ag?.other || 'Другое');
        parts.push(`<div class="op-sub"><b>💸 ${esc(t('op.ag.disc', { pct, base: ctx.money(base), off: ctx.money(base - total) }))}</b>
          <div class="dc-grid">
            ${fld(`${t('op.ag.reason')} *`, `<select class="search${st.bookTried && !f.discountReason ? ' op-missing' : ''}" data-op-f="discountReason" data-op-rerender><option value="">—</option>${reasons.map((r) => `<option value="${esc(r)}"${f.discountReason === r ? ' selected' : ''}>${esc(window.trRu ? window.trRu(r) : r)}</option>`).join('')}</select>`)}
            ${other ? fld(`${t('op.ag.comment')} *`, inp('discountComment', f.discountComment, 'maxlength="200"'), 'dc-wide') : ''}
          </div>
          ${ag && pct > ag.limit ? `<p class="muted jr-small">⏳ ${esc(t('op.ag.approve', { limit: ag.limit }))}</p>` : ''}</div>`);
      }
      return parts.join('');
    }
    function agentDisc() {
      const box = dlg?.querySelector('[data-op-agdisc]');
      if (box && st.draft?.form) box.innerHTML = agentDiscHtml(st.draft.form);
    }

    /* ---------------------------------------------- Предоплата брони по правилам компании */

    const PP_REASONS = ['regular', 'haggle', 'friend', 'short', 'onsite', 'other'];
    // «0 — оплатит при получении»: предоплату не брали, клиент платит всё при доставке (выдаче)
    const onsite = (f) => String(f.paid ?? '').trim() !== '' && amount(f.paid) === 0 && f.prepayReason === 'onsite';
    // «⚠ Только по предоплате» (клиент уже пропадал с брони) — «оплатит при получении» нельзя: список причин от сервера
    const ppReasons = (f) => PP_REASONS.filter((r) => (st.prepay?.reasons || PP_REASONS).includes(r) && (r !== 'onsite' || amount(f.paid) === 0));
    const boss = () => Boolean(ctx.isBoss?.());
    // Сумма, клиент, даты, техника — от них зависит предоплата по правилам
    const ppKeyOf = (f) => `${f.vehicleId}|${f.bookFrom}|${f.bookTo}|${amount(f.total)}|${f.clientId || ''}|${String(f.clientPhone || '').trim()}`;
    const quoteUrl = (f) => `/op/quote?vehicleId=${f.vehicleId}&from=${f.bookFrom}&to=${f.bookTo}&total=${amount(f.total) || ''}${f.requestId ? `&requestId=${encodeURIComponent(f.requestId)}` : ''}${comboOf(f) ? `&combo=${encodeURIComponent(JSON.stringify(comboOf(f)))}` : ''}`
      + `&clientId=${f.clientId || ''}&phone=${encodeURIComponent(String(f.clientPhone || '').trim())}`;
    /** Взятая предоплата против правил (как проверит сервер): below — меньше стандарта, under — ниже правил */
    function ppCheck(f) {
      const p = st.prepay;
      if (!p?.required) return { below: false, under: false };
      const paid = amount(f.paid);
      const below = paid < p.standard;
      return { below, under: below && (p.locked || paid < p.floor || paid === 0) };
    }
    // Сезон из «Прайса» — по-английски и по-тайски, если перевод есть
    const seasonName = (p) => { const n = p?.season?.name || ''; return n && window.trRu ? window.trRu(n) : n; };
    const stepLabel = (s) => (s.kind === 'none' ? t('op.pp.noPay')
      : s.kind === 'pct' ? (s.amount ? `${s.value}% = ${ctx.money(s.amount)}` : `${s.value}%`) : ctx.money(s.amount ?? s.value));
    /** Под предоплатой: что по правилам, ступени ①②③ (нажать — подставить), причина, если взяли меньше */
    function prepayHtml(f) {
      const p = st.prepay;
      if (!p || !f.vehicleId || !datesOk(f)) return '';
      const rulesLink = `<button type="button" class="linkbtn" data-op-rules>📚 ${esc(t('op.pp.rules'))}</button>`;
      if (!p.required) {
        const why = { short: t('op.pp.short', { n: p.freeDays, season: seasonName(p) }), own: t('op.pp.own'), level: t('op.pp.level'), none: t('op.pp.none', { season: seasonName(p) }) }[p.why];
        return why ? `<p class="muted jr-small op-pp">💳 ${esc(why)} · ${rulesLink}</p>` : '';
      }
      const steps = p.steps.filter((s) => s.n - 1 >= p.start && !(p.locked && s.n - 1 > p.start));
      const paid = amount(f.paid);
      const chk = ppCheck(f);
      const reasonMiss = st.bookTried && chk.below && !ppReasons(f).includes(f.prepayReason);
      const other = chk.below && f.prepayReason === 'other';
      return `<div class="op-sub op-pp">${goneWarn(p)}<b>💳 ${esc(t('op.pp.title'))}</b>
        <p class="muted jr-small">${esc(t('op.pp.rule', { season: seasonName(p), days: p.days, sum: ctx.money(p.standard), level: t(`op.pp.lv.${p.level}`) }))} · ${rulesLink}</p>
        <div class="chips">${steps.map((s) => `<button type="button" class="chip${s.amount !== null && paid === s.amount && String(f.paid ?? '').trim() !== '' ? ' active' : ''}" data-op-pp="${s.amount ?? ''}">${'①②③'[s.n - 1] || ''} ${esc(stepLabel(s))}</button>`).join('')}</div>
        ${chk.below ? `<p class="jr-small"><b>${esc(t('op.pp.reason'))} *</b></p>
          <div class="chips${reasonMiss ? ' op-missing' : ''}">${ppReasons(f).map((r) => `<button type="button" class="chip${f.prepayReason === r ? ' active' : ''}" data-op-ppr="${r}">${esc(t(`op.pp.r.${r}`))}</button>`).join('')}</div>
          ${other ? fld(`${t('op.pp.comment')} *`, inp('prepayComment', f.prepayComment, 'maxlength="200"', st.bookTried && !String(f.prepayComment || '').trim() ? ' op-missing' : ''), 'dc-wide') : ''}
          ${chk.under ? `<p class="muted jr-small">⚠️ ${esc(t(external() ? 'op.pp.underAgent' : 'op.pp.under'))}</p>` : ''}` : ''}
      </div>`;
    }
    /** Клиент уже пропадал с брони — «⚠ Только по предоплате»: сколько раз и последняя бронь */
    function goneWarn(p) {
      if (!p?.prepayOnly) return '';
      const gone = p.client?.gone || [];
      const last = gone[0];
      const lastText = last ? t('op.po.last', { card: last.card || '', date: last.from ? `${last.from.slice(8, 10)}.${last.from.slice(5, 7)}` : '' }) : '';
      return `<p class="op-po">⚠ ${esc(gone.length ? t('op.po.gone', { n: gone.length }) : t('op.po.mark'))}${lastText ? `: ${esc(lastText)}` : ''}. <b>${esc(t('op.po.only'))}</b>${boss() ? '' : ` — ${esc(t('op.po.noZero'))}`}</p>`;
    }
    function prepayBox() {
      const box = dlg?.querySelector('[data-op-prepay]');
      if (box && st.draft?.form) box.innerHTML = prepayHtml(st.draft.form);
    }
    /** Предоплата по правилам для текущей суммы и клиента (цену и свободу техники не трогаем) */
    async function loadPrepay() {
      const f = st.draft?.form;
      if (!f || f.kind !== 'booking' || !f.vehicleId || !datesOk(f)) return;
      st.ppKey = ppKeyOf(f);
      try {
        const r = await api(quoteUrl(f));
        if (st.draft?.form !== f) return;
        st.prepay = r.prepay || null;
        prepayBox();
      } catch { /* без подсказки: сервер всё равно проверит */ }
    }
    /** Перед «Подтвердить»: предоплата меньше правил — нужна причина (и своя причина для «Другое») */
    function prepayMissing(f) {
      // Только по предоплате: без предоплаты — только владелец или админ (с причиной)
      if (st.prepay?.prepayOnly && !(amount(f.paid) > 0) && !boss()) return 'prepay_only';
      if (!ppCheck(f).below) return null;
      if (!ppReasons(f).includes(f.prepayReason)) return 'prepay_reason_required';
      if (f.prepayReason === 'other' && !String(f.prepayComment || '').trim()) return 'prepay_comment_required';
      return null;
    }

    const HELMET_MODES = ['500', '800', 'free', 'own'];
    const HELMET_FREE = ['regular', 'long', 'gift', 'other'];
    /** Что ещё к брони: шлемы (байк) — сколько и почём за всю аренду, или детское кресло (машина) */
    function bookingExtrasHtml(f) {
      const v = vehicles().find((x) => String(x.id) === String(f.vehicleId));
      const car = v?.type === 'car';
      const num = (path, max) => `<select class="search" data-op-f="${path}" data-op-rerender>${Array.from({ length: max + 1 }, (_, i) => `<option value="${i}"${String(f[path] ?? 0) === String(i) ? ' selected' : ''}>${i}</option>`).join('')}</select>`;
      const helmets = (!v || !car) && amount(f.helmets) > 0;
      const miss = st.bookTried && helmetMissing(f);
      return `<div class="op-sub"><b>${esc(t('op.bkExtras'))}</b>
        <div class="dc-grid">
          ${!v || !car ? fld(`🪖 ${t('op.helmets')}`, num('helmets', 4)) : ''}
          ${!v || car ? fld(`👶 ${t('op.childSeat')}`, num('childSeat', 3)) : ''}
        </div>
        ${helmets ? `<p class="jr-small"><b>${esc(t('op.hm.price'))} *</b></p>
          <div class="chips${miss === 'booking_helmet_price_required' && !f.helmetMode ? ' op-missing' : ''}">${HELMET_MODES.map((m) => `<button type="button" class="chip${f.helmetMode === m ? ' active' : ''}" data-op-hm="${m}">${esc(m === 'free' ? t('op.hm.free') : m === 'own' ? t('op.hm.own') : ctx.money(Number(m)))}</button>`).join('')}</div>
          ${f.helmetMode === 'own' ? `<div class="dc-grid">${fld(`${t('op.hm.ownPrice')} *`, inp('helmetPrice', f.helmetPrice, 'inputmode="numeric" placeholder="฿"', miss === 'booking_helmet_price_required' ? ' op-missing' : ''))}</div>` : ''}
          ${f.helmetMode === 'free' ? `<p class="jr-small"><b>${esc(t('op.hm.why'))} *</b></p>
            <div class="chips${miss === 'booking_helmet_free_reason' ? ' op-missing' : ''}">${HELMET_FREE.map((r) => `<button type="button" class="chip${f.helmetFreeReason === r ? ' active' : ''}" data-op-hfr="${r}">${esc(t(`bk.hf.${r}`))}</button>`).join('')}</div>
            ${f.helmetFreeReason === 'other' ? fld(`${t('op.pp.comment')} *`, inp('helmetFreeNote', f.helmetFreeNote, 'maxlength="120"', miss === 'booking_helmet_free_note' ? ' op-missing' : ''), 'dc-wide') : ''}` : ''}
          <p class="muted jr-small">${esc(t('op.hm.hint'))}</p>` : ''}
        <p class="muted jr-small">${esc(t('op.bkExtrasHint'))}</p></div>`;
    }
    /** Шлемы есть — нужна цена: 500, 800, своя (больше 0) или бесплатно с причиной (как проверит сервер) */
    function helmetMissing(f) {
      const v = vehicles().find((x) => String(x.id) === String(f.vehicleId));
      if (v?.type === 'car' || !(amount(f.helmets) > 0)) return null;
      if (!HELMET_MODES.includes(f.helmetMode)) return 'booking_helmet_price_required';
      if (f.helmetMode === 'own' && !(amount(f.helmetPrice) > 0)) return 'booking_helmet_price_required';
      if (f.helmetMode === 'free' && !HELMET_FREE.includes(f.helmetFreeReason)) return 'booking_helmet_free_reason';
      if (f.helmetMode === 'free' && f.helmetFreeReason === 'other' && !String(f.helmetFreeNote || '').trim()) return 'booking_helmet_free_note';
      return null;
    }
    /** Обязательное поле брони пустое (0 — не пусто: «без залога», «доставка бесплатно») */
    function bookEmpty(f, path) {
      const v = String(f[path] ?? '').trim();
      if (['total', 'deposit', 'deliveryFee', 'returnFee', 'paid'].includes(path)) return v.replace(/[^\d]/g, '') === '';
      if (path === 'deliveryTime' || path === 'returnTime') return !/^\d{2}:\d{2}$/.test(v);
      return !v;
    }
    /** Первое незаполненное обязательное поле брони (как проверит сервер) или null */
    function bookMissing(f) {
      const need = ['total', 'deposit', 'clientPay', 'handover'];
      if (f.handover === 'delivery') need.push('deliveryFee', 'deliveryTime', 'deliveryAddress');
      if (f.returnPickup === 'yes') need.push('returnTime', 'returnFee');
      need.push('paid');
      return need.find((k) => (k === 'clientPay' ? !CLIENT_PAY.includes(f.clientPay) : k === 'handover' ? !HANDOVER.includes(f.handover) : bookEmpty(f, k))) || null;
    }
    const minutes = (hhmm) => { const m = /^(\d{1,2}):(\d{2})/.exec(hhmm || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
    /** Цена доставки по времени (из «Настроек»): днём — обычная, к открытию — ранняя, в другое время — сверхурочная */
    function deliveryFeeFor(time) {
      const p = st.dlvPrices;
      if (!p) return 0;
      const x = minutes(time);
      if (x === null) return p.day;
      const h = p.hours || {};
      if (x >= minutes(h.from) && x <= minutes(h.to)) return p.day;
      if (x >= minutes(h.open) && x < minutes(h.from)) return p.early;
      return p.overtime;
    }
    /** Подсказка под ценой доставки: какую цену подставили и почему */
    function feeHint(f) {
      const p = st.dlvPrices;
      if (!p) return '';
      const h = p.hours || {};
      return t('op.feeHint', { day: ctx.money(p.day), from: h.from || '', to: h.to || '', overtime: ctx.money(p.overtime), early: ctx.money(p.early), open: h.open || '' })
        + (f.deliveryFeeAuto ? ` ${t('op.feeAuto')}` : '');
    }
    /** Забор техники: цена по времени, как у доставки */
    function retHint(f) {
      const p = st.dlvPrices;
      if (!p) return '';
      return t('op.retHint') + (f.returnFeeAuto ? ` ${t('op.feeAuto')}` : '');
    }
    /** Забираем технику у клиента: подставить цену по времени (пока её не вписали руками) */
    function bookReturn() {
      const f = st.draft?.form;
      if (!f || f.kind !== 'booking') return;
      if (f.returnPickup === 'yes') {
        const fee = deliveryFeeFor(f.returnTime);
        if (fee && (!String(f.returnFee ?? '').trim() || f.returnFeeAuto) && f.returnFee !== String(fee)) {
          f.returnFee = String(fee);
          f.returnFeeAuto = true;
          st.dirty = true;
          scheduleSave();
          const el = dlg?.querySelector('[data-op-f="returnFee"]');
          if (el) el.value = f.returnFee;
        }
        const hint = dlg?.querySelector('[data-op-rethint]');
        if (hint) hint.textContent = retHint(f);
      } else if (f.returnFeeAuto) {
        f.returnFee = '';
        f.returnFeeAuto = false;
        st.dirty = true;
        scheduleSave();
      }
    }
    /** Доставка: подставить цену по времени (пока её не вписали руками); самовывоз — цены доставки нет */
    function bookDelivery() {
      const f = st.draft?.form;
      if (!f || f.kind !== 'booking') return;
      if (f.handover === 'delivery') {
        const fee = deliveryFeeFor(f.deliveryTime);
        if (fee && (!String(f.deliveryFee ?? '').trim() || f.deliveryFeeAuto) && f.deliveryFee !== String(fee)) {
          f.deliveryFee = String(fee);
          f.deliveryFeeAuto = true;
          st.dirty = true;
          scheduleSave();
          const el = dlg?.querySelector('[data-op-f="deliveryFee"]');
          if (el) el.value = f.deliveryFee;
        }
        const hint = dlg?.querySelector('[data-op-feehint]');
        if (hint) hint.textContent = feeHint(f);
      } else if (f.handover === 'pickup' && f.deliveryFeeAuto) {
        f.deliveryFee = '';
        f.deliveryFeeAuto = false;
        st.dirty = true;
        scheduleSave();
      }
    }
    const amount = (v) => Number(String(v ?? '').replace(/[^\d.]/g, '')) || 0;
    // Залог: баты, доллары, рубли, евро (не баты — отдельно от суммы в батах)
    const DEP_CURS = ['THB', 'USD', 'USDT', 'RUB', 'EUR'];
    const DEP_LABEL = ({ THB: '฿ THB', USD: '$ USD', USDT: '₮ USDT', RUB: '₽ RUB', EUR: '€ EUR' });
    /** «🧮 Расчёт» под формой: аренда по сезонам «Прайса», допы, итого, предоплата, залог, сколько взять при доставке */
    function bookInfoHtml(f) {
      const calc = window.STAFF_BOOKCALC;
      if (!calc || !f.vehicleId || !datesOk(f)) return `<p class="muted jr-small">${esc(t('op.bookHint'))}</p>`;
      const paid = String(f.paid ?? '').trim() === '' ? null : amount(f.paid);
      const c = calc.build(f, st.bookQuote, paid);
      return `${othersHtml()}${st.bookQuote && !st.bookQuote.total ? `<p class="muted jr-small">${esc(t('op.bookNoPrice'))}</p>` : ''}
        ${calc.html(c, { t, esc, money: ctx.money, seasonName: ctx.seasonName })}`;
    }
    /** «ℹ На эту модель на эти даты есть ещё заявка №N (ведёт X)» — ничего не блокирует */
    function othersHtml() {
      const list = st.bookOthers || [];
      if (!list.length) return '';
      // last — эта бронь заберёт у заявки последнюю свободную машину: «⛔ останется без машины» (не блокирует)
      const rows = list.map((o) => `<li>${esc(t(o.leader ? 'op.others.led' : 'op.others.free', { id: o.id, leader: o.leader || '', model: o.model || '', from: dm(o.from), to: dm(o.to) }))}${o.last
        ? `<br><b class="op-others-last">⛔ ${esc(t(o.leader ? 'op.others.last' : 'op.others.lastFree', { id: o.id, leader: o.leader || '' }))}</b>` : ''}</li>`).join('');
      const last = list.some((o) => o.last);
      return `<div class="op-sub op-others${last ? ' op-others--last' : ''}"><b>${last ? '⛔' : 'ℹ'} ${esc(t('op.others.title', { n: list.length }))}</b><ul>${rows}</ul><p class="muted jr-small">${esc(t(last ? 'op.others.lastHint' : 'op.others.hint'))}</p></div>`;
    }
    /** Дней брони, как в договоре: с дня выдачи по день возврата включительно */
    function bookDays(f) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(f.bookFrom || '') || !/^\d{4}-\d{2}-\d{2}$/.test(f.bookTo || '') || f.bookTo < f.bookFrom) return 0;
      return Math.round((Date.parse(`${f.bookTo}T00:00:00Z`) - Date.parse(`${f.bookFrom}T00:00:00Z`)) / 86400000) + 1;
    }
    /** Поле формы брони: подставить значение, если его ещё не вписали руками */
    function bookSet(f, key, value) {
      if (!value || (amount(f[key]) && !f[`${key}Auto`])) return;
      f[key] = String(value);
      f[`${key}Auto`] = true;
      const el = dlg?.querySelector(`[data-op-f="${key}"]`);
      if (el) el.value = f[key];
    }
    /** Цену за сутки поменяли — сумма аренды = цена × дни (пока сумму не вписали руками) */
    function bookPerDay() {
      const f = st.draft?.form;
      const days = f ? bookDays(f) : 0;
      if (days && amount(f.perDay)) bookSet(f, 'total', amount(f.perDay) * days);
    }
    /** Сумму вписали руками — цена за сутки = сумма ÷ дни (пока цену за сутки не вписали руками) */
    function bookTotalToDay() {
      const f = st.draft?.form;
      const days = f ? bookDays(f) : 0;
      if (days && amount(f.total)) bookSet(f, 'perDay', Math.round(amount(f.total) / days));
    }
    function bookInfo() {
      const box = dlg?.querySelector('[data-op-bookinfo]');
      if (box && st.draft?.form) box.innerHTML = bookInfoHtml(st.draft.form);
    }
    /** Цена брони по «Прайсу»: подставляем, пока сумму не вписали руками */
    async function bookingQuote() {
      const f = st.draft?.form;
      if (f?.kind === 'booking' && !st.dlvPrices) {
        try { st.dlvPrices = (await api('/op/quote')).delivery || null; bookDelivery(); } catch { /* цену доставки впишут */ }
      }
      if (!f || f.kind !== 'booking' || !f.vehicleId || !/^\d{4}-\d{2}-\d{2}$/.test(f.bookFrom || '') || !/^\d{4}-\d{2}-\d{2}$/.test(f.bookTo || '') || f.bookTo < f.bookFrom) return;
      try {
        const r = await api(quoteUrl(f));
        if (st.draft?.form !== f) return;
        st.bookQuote = r.quote;
        st.prepay = r.prepay || null;
        st.bookFree = r.free;
        // Другие открытые заявки на эту модель и даты — только подсказка, машину держит бронь
        st.bookOthers = Array.isArray(r.others) ? r.others : [];
        st.agentInfo = r.agent || null;
        if (r.delivery) st.dlvPrices = r.delivery;
        // Байк — по умолчанию один шлем (менеджер поменяет); машина — шлемов нет
        const v = vehicles().find((x) => String(x.id) === String(f.vehicleId));
        if (f.helmets === undefined && v && v.type !== 'car') {
          f.helmets = '1';
          const el = dlg?.querySelector('[data-op-f="helmets"]');
          if (el) el.value = '1';
        }
        bookDelivery();
        // Сумма, цена за сутки и залог из «Прайса» — пока их не вписали руками (залог «Прайса» — в батах)
        if (r.quote?.total) bookSet(f, 'total', r.quote.total);
        if (r.quote?.perDay) bookSet(f, 'perDay', r.quote.perDay);
        if (r.quote?.deposit && (f.depositCur || 'THB') === 'THB') bookSet(f, 'deposit', r.quote.deposit);
        // Сумма могла подставиться из «Прайса» — предоплата посчитана от неё же (сервер берёт прайс, если суммы нет)
        if (!amount(f.total) || amount(f.total) === r.quote?.total) st.ppKey = ppKeyOf(f);
        else { clearTimeout(ppTimer); ppTimer = setTimeout(loadPrepay, 0); }
        st.dirty = true;
        scheduleSave();
        bookInfo();
        agentDisc();
        prepayBox();
        const cb = dlg?.querySelector('[data-op-combo]');
        if (cb && comboOf(f)) cb.innerHTML = comboHtml(f);
      } catch { /* сумму впишут вручную */ }
    }
    // Клиента выбрали из базы — он в шаге «С кем»; для возврата, продления и т. п. — сразу и его техника
    ctx.pick?.on('op-client', (c) => {
      const d = st.draft;
      if (!d) return;
      const f = d.form || (d.form = { kind: d.hint });
      Object.assign(f, {
        clientId: c.clientId || null, clientName: c.name || '', clientPhone: c.phone || '', clientPassport: c.passport || '',
        clientNationality: c.nationality || '', clientLicense: c.license || '', clientAddress: c.address || '', clientRead: null
      });
      if (f.income && !f.income.payer) f.income.payer = f.clientName;
      st.clientEdit = false;
      st.dirty = true;
      scheduleSave();
      if (SUBJECT[d.hint]?.client === 'find' && !f.vehicleId) {
        const plate = plateDigits(c.rent?.plates?.[0]);
        const v = plate.length >= 3 ? vehicles().find((x) => plateDigits(x.plate) === plate || plateDigits(x.plate).endsWith(plate)) : null;
        if (v) { pickVehicle(v.id); return; }
        if (c.contract?.id) { pickVehicle(0, c.contract.id); return; }
        if (SUBJECT[d.hint].vehicle === 'need') st.msg = { kind: 'ok', text: t('op.client.noRental') };
      }
      render();
    });

    /** Выбрали технику (из поиска, по клиенту или по договору) — в форму и что с ней сейчас */
    async function pickVehicle(id, contractId = 0) {
      const d = st.draft;
      if (!d) return;
      const f = d.form || (d.form = { kind: d.hint });
      st.vq = '';
      st.carQ = '';
      st.msg = null;
      if (id) f.vehicleId = id;
      st.dirty = true;
      render();
      await vehicleChanged('vehicleId', id, contractId);
    }

    /** Приход: оплата аренды, доп. услуг, залог, компенсация ущерба */
    function incomeHtml(p, f) {
      const i = f.income || {};
      return `<div class="dc-grid">
          ${fld(t('op.amount'), inp('income.amount', i.amount, 'inputmode="decimal"', unsure('amount')))}
          ${fld(t('op.currency'), `<select class="search" data-op-f="income.currency">${CURRENCIES.map((c) => `<option${(i.currency || 'THB') === c ? ' selected' : ''}>${c}</option>`).join('')}</select>`)}
          ${fld(t('op.category'), catSel('income.category', i.category, 'income'))}
          ${fld(t('op.method'), paySel('income.method', i.method))}
          ${fld(t('op.date'), inp('income.date', i.date || bkkToday(), `type="date" max="${bkkToday()}"`))}
          ${fld(t('op.payer'), inp('income.payer', i.payer))}
          ${fld(t('op.what'), inp('income.note', i.note), 'dc-wide')}
        </div>`;
    }

    /** Возврат залога отдельно от возврата техники */
    function refundHtml(p, f) {
      prefillRefund(p, f);
      return `${rentOpenAsk(p, f)}${refundFields(f, p)}${depositBox(p, f)}
        <div class="dc-grid">${fld(t('op.date'), inp('refundDate', f.refundDate || bkkToday(), `type="date" max="${bkkToday()}"`))}</div>
        ${deductionsHtml(p, f, 'op.depForeignNoteInc')}
        ${fld(t('op.what'), inp('note', f.note))}`;
    }

    /**
     * Возврат залога, а аренда в портале ещё открыта: «Машину вернули?» — «Оформить возврат» меняет вид операции
     * на «Возврат» с той же машиной (залог вернётся в нём же), «Нет» — только возврат залога
     */
    function rentOpenAsk(p, f) {
      if (p?.holder?.kind !== 'rent' || f.rentOpenNo || !allowed().includes('return')) return '';
      const n = p.contract?.number || '';
      return `<div class="op-dupe op-rentask"><p>🔑 ${esc(t(n ? 'op.rentOpenAsk' : 'op.rentOpenAskNoNum', { n }))}</p>
        <div class="dc-actions"><button type="button" class="btn btn--primary" data-op-hint="return">↩️ ${esc(t('op.rentOpenReturn'))}</button>
        <button type="button" class="btn" data-op-rentno>${esc(t('op.rentOpenNo'))}</button></div></div>`;
    }

    /** Выплата: зарплата, владельцу техники — расход со статьёй и «кому» */
    function payoutHtml(p, f) {
      // Зарплата и переработка — сотрудник из списка (в полях расхода); владельцу машины и прочим — «Кому» текстом
      const staffPay = STAFF_PAY.includes(f.expense?.category || 'salary');
      return `${staffPay ? '' : `<div class="dc-grid">${fld(t('op.payee'), inp('payee', f.payee), 'dc-wide')}</div>`}${expenseFields(f, 'salary')}`;
    }

    function swapHtml(p, f) {
      return `<div class="mk-label">↩️ ${esc(t('op.oldVehicle'))}</div>
        <div class="dc-grid">${fld(t('dc.mileage'), inp('mileage', f.mileage, 'inputmode="numeric"', unsure('mileage')))}${fld(t('dc.fuel'), fuelSel('fuel', f.fuel))}</div>
        <div class="dc-grid">${fld(t('op.newVehicle'), vehicleSel('newVehicleId', f.newVehicleId, true), 'dc-wide')}</div>
        <div class="dc-grid">${fld(t('dc.mileage'), inp('newMileage', f.newMileage, 'inputmode="numeric"', unsure('newMileage')))}${fld(t('dc.fuel'), fuelSel('newFuel', f.newFuel))}</div>
        ${fld(t('dc.reason'), inp('reason', f.reason))}
        ${fld(t('op.swapMode'), `<select class="search" data-op-f="swapMode">${['continue', 'new'].map((m) => `<option value="${m}"${(f.swapMode || 'continue') === m ? ' selected' : ''}>${esc(t(`op.swapMode.${m}`))}</option>`).join('')}</select>`, 'dc-wide')}
        <div class="dc-grid">${courierSel(f)}</div>`;
    }

    function receiptSel(f) {
      const photos = st.draft?.photos || [];
      if (!photos.length) return '';
      return fld(t('op.receipt'), `<select class="search" data-op-f="receipt"><option value="">—</option>${photos.map((ph) => `<option value="${ph.i}"${String(f.receipt) === String(ph.i) ? ' selected' : ''}>${esc(t('op.photoN', { n: ph.i + 1 }))}</option>`).join('')}</select>`);
    }

    /** Сотрудник для зарплаты: выбранный или тот, чьё имя уже вписано (ИИ, «Кому») */
    function payeeGuess(e, f) {
      const list = st.payees || [];
      if (e.staffId && list.some((x) => x.id === Number(e.staffId))) return Number(e.staffId);
      const hint = String(f.payee || e.vendor || '').trim().toLowerCase();
      if (!hint) return null;
      const hit = list.filter((x) => x.name.toLowerCase().includes(hint) || hint.includes(x.name.toLowerCase()));
      return hit.length === 1 ? hit[0].id : null;
    }

    /** «Что произошло» с первого шага — сразу, как на экране (в черновик он уходит с задержкой) */
    const stepNote = () => String(dlg?.querySelector('[data-op-note]')?.value ?? st.note ?? st.draft?.note ?? '').trim();

    /** «За что»: у личных расходов обязательно. Уже написали на первом шаге — это и есть пояснение, второй раз не просим */
    function whatField(e, cat) {
      const said = stepNote();
      const must = cat === 'personal';
      const hint = said && !String(e.note || '').trim() ? said.slice(0, 120) : must ? t('op.whatHint') : '';
      const miss = must && st.whatTried && !said && !String(e.note || '').trim() ? ' op-missing' : '';
      return `${fld(`${t('op.what')}${must ? ' *' : ''}`, inp('expense.note', e.note, `maxlength="300" data-op-what placeholder="${esc(hint)}"`, miss), 'dc-wide')}
          ${said ? `<p class="muted jr-small dc-wide">ℹ️ ${esc(t('op.whatFrom'))}</p>` : ''}`;
    }

    const TAX_CATS = ['tax', 'insurance'];
    /** Налог и страховка — за конкретную машину: номер или отметка. Прячутся в другой статье — подскажет сервер (st.carAsk) */
    function carBox(f, cat) {
      const e = f.expense || {};
      if (!TAX_CATS.includes(cat) && !st.carAsk && !e.noCar) return '';
      const v = f.vehicleId ? vehicles().find((x) => x.id === f.vehicleId) : null;
      if (f.vehicleId) return `<p class="op-car__ok dc-wide">${vIcon(v)} ${esc(t('op.car.for'))} <b>${esc(v ? `${vName(v)} · ${v.plate}` : `#${f.vehicleId}`)}</b> <button type="button" class="link jr-small" data-op-unpick="vehicle">${esc(t('op.change'))}</button></p>`;
      return `<fieldset class="op-car dc-wide${st.carTried && !e.noCar ? ' op-missing' : ''}"><legend>🚗 ${esc(t('op.car.q'))} *</legend>
          <input class="search" type="search" data-op-carq value="${esc(st.carQ || '')}" placeholder="${esc(t('op.car.ph'))}" autocomplete="off" enterkeyhint="search" aria-label="${esc(t('op.car.q'))}">
          <div class="pick-list" data-op-carlist>${carHits()}</div>
          <div class="chips">${['private', 'company'].map((k) => `<button type="button" class="chip${e.noCar === k ? ' active' : ''}" data-op-nocar="${k}" aria-pressed="${e.noCar === k}">${esc(t(`op.car.${k}`))}</button>`).join('')}</div>
          <p class="muted jr-small">ℹ️ ${esc(t('op.car.many'))}</p></fieldset>`;
    }
    function carHits() {
      const q = String(st.carQ || '').trim().toLowerCase();
      if (!q) return '';
      const num = plateDigits(q);
      const list = vehicles().filter((v) => (num ? plateDigits(v.plate).includes(num) : vName(v).toLowerCase().includes(q))).slice(0, 6);
      return list.map((v) => `<button type="button" class="pick-item" data-op-vpick="${v.id}"><span>${vIcon(v)} <b>${esc(vName(v))}</b> <span class="muted">${esc(v.plate)}</span></span></button>`).join('')
        || `<p class="muted jr-small">${esc(t('op.vehicleNone'))}</p>`;
    }

    function expenseFields(f, defCat = '') {
      const e = f.expense || {};
      const cat = e.category || defCat;
      const staffPay = STAFF_PAY.includes(cat);
      const who = staffPay ? payeeGuess(e, f) : null;
      const staffSel = staffPay ? fld(`👤 ${t('op.payeeStaff')} *`, `<select class="search" data-op-f="expense.staffId" data-op-staff required><option value="">—</option>${(st.payees || [])
        .map((x) => `<option value="${x.id}"${x.id === who ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`, 'dc-wide') : '';
      // К зарплате техника не относится — если её выбрали на шаге 2, подсказать, что её не будет
      const noVehicle = staffPay && f.vehicleId ? `<p class="muted jr-small dc-wide">ℹ️ ${esc(t('op.payNoVehicle'))}</p>` : '';
      return `<div class="dc-grid">
          ${fld(t('op.amount'), inp('expense.amount', e.amount, 'inputmode="decimal"', unsure('amount')))}
          ${fld(t('op.currency'), `<select class="search" data-op-f="expense.currency">${CURRENCIES.map((c) => `<option${(e.currency || 'THB') === c ? ' selected' : ''}>${c}</option>`).join('')}</select>`)}
          ${fld(t('op.date'), inp('expense.date', e.date, 'type="date"', unsure('date')))}
          ${fld(t('op.category'), `<select class="search${unsure('category')}" data-op-f="expense.category" data-op-rerender><option value="">—</option>${CATEGORIES.map((c) => `<option value="${c}"${cat === c ? ' selected' : ''}>${esc(t(`op.cat.${c}`))}</option>`).join('')}</select>`)}
          ${fld(`${t('op.method')} *`, `<select class="search" data-op-f="expense.method" data-op-method required><option value="">—</option>${METHODS.map((m) => `<option value="${m}"${e.method === m ? ' selected' : ''}>${esc(t(`op.pay.${m}`))}</option>`).join('')}</select>`)}
          ${staffPay ? '' : fld(t('op.vendor'), inp('expense.vendor', e.vendor))}
          ${staffSel}${noVehicle}
          ${staffPay ? '' : carBox(f, cat)}
          ${whatField(e, cat)}
          ${cat === 'other' ? `<p class="muted jr-small dc-wide">ℹ️ ${esc(t('op.otherDepositTip'))}</p>` : ''}
          ${receiptSel(f)}
        </div>`;
    }

    function serviceHtml(p, f) {
      const radios = ACTIONS.map((a) => `<label class="mk-radio"><input type="radio" name="op-action" value="${a}" data-op-f="action" data-op-rerender${f.action === a ? ' checked' : ''}> ${esc(t(`op.action.${a}`))}</label>`).join('');
      // ТО: что сделали — в сервисную книжку (масло и масляный фильтр отмечены сразу)
      const works = f.works || {};
      const on = (w) => (works[w] === undefined ? ['oil', 'oil_filter'].includes(w) : works[w] === true);
      const worksBox = f.action === 'maintenance' ? `<div class="op-sub op-works"><b>${esc(t('cr.works'))}</b>
          ${WORKS.map((w) => `<label class="check"><input type="checkbox" data-op-f="works.${w}"${on(w) ? ' checked' : ''}> ${esc(t(`cr.w.${w}`))}</label>`).join('')}
          ${fld(t('cr.other'), inp('worksOther', f.worksOther, 'maxlength="120"'))}
          <p class="muted jr-small">${esc(t('cr.opTip'))}</p></div>` : '';
      // В ремонт — обязательно до какого дня (календарь, сайт и боты)
      const untilBox = f.action === 'to_repair' ? `<div class="dc-grid">${fld(`${t('fs.repairUntil')} *`, `<input class="search${st.repairTried && !f.repairUntil ? ' op-missing' : ''}" type="date" data-op-f="repairUntil" data-op-until min="${ctx.today()}" value="${esc(f.repairUntil || '')}" required>`)}
          <p class="muted jr-small dc-span2">${esc(t('fs.repairUntilTip'))}</p></div>` : '';
      return `<div class="op-sub"><b>${esc(t('op.whatDone'))}</b>${radios}</div>${worksBox}${untilBox}
        <div class="dc-grid">${fld(t('dc.mileage'), inp('mileage', f.mileage, 'inputmode="numeric"', unsure('mileage')))}${fld(t('op.serviceNote'), inp('note', f.note), 'dc-span2')}</div>
        <details class="op-sub"${f.expense?.amount ? ' open' : ''}><summary><b>🧾 ${esc(t('op.serviceCost'))}</b></summary>${expenseFields(f)}</details>`;
    }

    function expenseHtml(p, f) {
      return expenseFields(f);
    }

    function issueHtml(p) {
      const c = p.contract || {};
      const lines = [];
      if (c.fields?.name) lines.push(`👤 ${esc(c.fields.name)}`);
      lines.push(c.vehicle ? `🚗 ${esc(c.vehicle.model)} · ${esc(c.vehicle.plate)}` : `🚗 ${esc(t('dc.ai.vehicleNone'))}`);
      if (c.booking) lines.push(`📅 ${esc(dm(c.booking.from))} – ${esc(dm(c.booking.to))}`);
      return `<ul class="dc-ai-lines">${lines.map((l) => `<li>${l}</li>`).join('')}</ul>
        <p class="muted jr-small">${esc(t('op.issueHint'))}</p>
        <button type="button" class="btn btn--primary" data-op-issue>📄 ${esc(t('op.openContract'))}</button>`;
    }

    function doneHtml() {
      // Отчёт в группе: ушёл или ждёт бота (бот не на связи — уйдёт сам после подключения)
      const waNote = (wa) => (wa === 'sent' ? ` · 💬 ${esc(t('op.toGroup'))}` : wa === 'queued' ? ` · ⏱ ${esc(t('op.toGroupLater'))}` : '');
      const items = (st.done || []).map((x) => {
        if (x.type === 'doc') return `<li>📄 ${esc(t(`op.done.${x.kind}`, { no: x.number }))}${x.photos ? ` · 📷 ${x.photos}` : ''} <button type="button" class="link jr-small" data-op-opendoc="${x.contractId}">${esc(t('op.openDoc'))}</button></li>`;
        if (x.type === 'status') return `<li>🚗 ${esc(t(`op.done.status.${x.kind}`, { plate: x.plate }))}${waNote(x.wa)}</li>`;
        if (x.type === 'expense') return `<li>🧾 ${esc(t('op.done.expense', { sum: ctx.money(x.thb), cat: t(`op.cat.${x.category}`) }))}${x.payee ? ` · 👤 ${esc(x.payee)}` : ''}${waNote(x.wa)}</li>`;
        if (x.type === 'mileage' || x.type === 'maintenance') return `<li>🔧 ${esc(t(`op.done.${x.type}`, { plate: x.plate, km: x.mileage ?? '' }))}</li>`;
        if (x.type === 'client') return `<li>👤 ${esc(t('op.done.client', { name: x.name }))}</li>`;
        if (x.type === 'request') return `<li>📋 ${esc(t('op.done.request', { id: x.id }))}</li>`;
        if (x.type === 'charge') return `<li>✅ ${esc(t('op.done.charge', { no: x.number }))}</li>`;
        if (x.type === 'discount') return `<li>💸 ${esc(t(x.status === 'pending' ? 'op.done.discPending' : 'op.done.disc', { pct: x.percent }))}</li>`;
        if (x.type === 'extension') return `<li>📅 ${esc(t('op.done.extendRent', { plate: x.plate, date: dm(x.to) }))}</li>`;
        if (x.type === 'money') return `<li>${x.dir === 'in' ? '💰' : '💵'} ${esc(t(`op.done.money.${x.kind}`, { sum: ctx.money(x.thb) }))}${waNote(x.wa)}</li>`;
        return '';
      }).join('');
      return `<p class="md-status is-ok">✓ ${esc(t('op.doneTitle'))}</p><ul class="op-done">${items}</ul>
        <div class="dc-actions"><button type="button" class="btn btn--primary" data-op-new>＋ ${esc(t('op.new'))}</button><button type="button" class="btn" data-op-close>${esc(t('vh.close'))}</button></div>`;
    }

    /* ------------------------------------------------- Сохранение и связь */

    async function ensureDraft() {
      if (st.draft) return st.draft;
      st.draft = (await api('/op/draft', { body: { hint: st.pendingHint || null } })).draft;
      st.pendingHint = null;
      startPoll();
      return st.draft;
    }

    /** Черновик пустой (выбран только вид, ничего не внесено) — удалить, чтобы не копились */
    async function dropIfEmpty(inAct = false) {
      // Окно закрыли сразу после ввода — текст сначала сохраняем
      if (!inAct && !st.busy && !st.done) { try { await flushNote(); } catch { /* сохранять некуда */ } if (!st.open) stopPoll(); }
      const d = st.draft;
      if (!d || st.done || st.uploading || (st.busy && !inAct)) return;
      await flushSave();
      const cur = st.draft?.id === d.id ? st.draft : d;
      if (cur.filled !== false || cur.status !== 'open') return;
      try { await api('/op/draft/cancel', { body: { id: cur.id } }); } catch { return; }
      if (st.draft?.id === cur.id) noDraft();
      st.drafts = (st.drafts || []).filter((x) => x.id !== cur.id);
    }

    /** Черновика нет — и набранного в нём текста тоже */
    function noDraft() { st.draft = null; st.note = null; }

    function setDraft(d) {
      st.draft = d;
      st.remote = false;
    }

    /** Поля формы → на сервер (через 0,6 с после последней правки) */
    function scheduleSave() {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(flushSave, 600);
    }
    async function flushSave() {
      clearTimeout(saveTimer);
      saveTimer = null;
      const d = st.draft;
      if (!d || !st.dirty) return;
      st.dirty = false;
      try {
        setDraft((await api('/op/draft/update', { body: { id: d.id, form: d.form, version: d.version } })).draft);
      } catch (err) {
        if (err.code === 'draft_changed') { st.remote = true; render(); }
      }
    }

    function startPoll() {
      stopPoll();
      pollTimer = setInterval(async () => {
        if (!st.open || !st.draft || st.busy || document.hidden) return;
        try {
          const fresh = (await api(`/op/draft?id=${st.draft.id}`)).draft;
          if (fresh.version === st.draft.version) return;
          if (fresh.status !== 'open') { noDraft(); st.view = 'list'; await loadList(); st.msg = { kind: 'ok', text: t('op.closedElsewhere') }; render(); return; }
          // Что-то поменяли на другом устройстве: если здесь сейчас не печатают — показываем сразу
          const typing = dlg.contains(document.activeElement) && document.activeElement.matches('input, textarea, select');
          if (typing || saveTimer || st.dirty) { st.remote = true; render(); return; }
          setDraft(fresh);
          render();
        } catch { /* следующая попытка */ }
      }, POLL_MS);
    }
    function stopPoll() { clearInterval(pollTimer); pollTimer = null; }

    async function act(kind, fn) {
      st.busy = kind;
      st.msg = null;
      render();
      try {
        if (kind !== 'apply') await flushNote();
        await fn();
      } catch (err) {
        st.msg = { kind: 'error', text: errText(err) };
      }
      st.busy = null;
      render();
    }

    async function addFiles(files) {
      await ensureDraft();
      // Выбранная техника — на сервер до фото: при возврате он сразу сверит их с фото выдачи
      try { await flushSave(); } catch { /* сохранится позже */ }
      // Ошибка прошлой загрузки («старое фото» и т. п.) к новым фото не относится
      if (st.msg?.kind === 'error') st.msg = null;
      let n = 0;
      for (const file of files) {
        st.uploading = t('op.uploading', { i: ++n, n: files.length });
        render();
        try {
          const blob = await ctx.prepareShot(file);
          setDraft((await ctx.uploadImage(`/op/draft/photo?id=${st.draft.id}`, blob)).draft);
        } catch (err) {
          st.msg = { kind: 'error', text: errText(err) };
        }
      }
      st.uploading = null;
      render();
    }

    /* ------------------------------------------------------- Поля формы */

    function setPath(obj, pathStr, value) {
      const parts = pathStr.split('.');
      let o = obj;
      for (let i = 0; i < parts.length - 1; i++) {
        const k = /^\d+$/.test(parts[i]) ? Number(parts[i]) : parts[i];
        if (o[k] === undefined || o[k] === null) o[k] = /^\d+$/.test(parts[i + 1]) ? [] : {};
        o = o[k];
      }
      const last = parts[parts.length - 1];
      o[/^\d+$/.test(last) ? Number(last) : last] = value;
    }
    function getPath(obj, pathStr) { return pathStr.split('.').reduce((o, k) => (o == null ? o : o[/^\d+$/.test(k) ? Number(k) : k]), obj); }

    function readControl(el) {
      if (el.type === 'checkbox') return el.checked;
      if (el.type === 'radio') return el.value;
      if (['receipt'].includes(el.dataset.opF)) return el.value === '' ? null : Number(el.value);
      if (el.dataset.opVehicle !== undefined || el.dataset.opStaff !== undefined) return el.value ? Number(el.value) : null;
      return el.value;
    }

    /** Выбрали технику (или договор клиента) — подтянуть её статус и договор, поля формы по договору */
    async function vehicleChanged(pathStr, id, contractId = 0) {
      if (pathStr !== 'vehicleId' || (!id && !contractId)) return;
      try {
        // contractId — из карточки аренды или договор клиента: договор именно этой аренды
        const v = await api(`/op/vehicle?id=${id || ''}&lang=${lang()}${contractId ? `&contractId=${contractId}` : ''}`);
        const d = st.draft;
        if (!d || !v.vehicle) return;
        const f = d.form || (d.form = { kind: d.hint });
        f.vehicleId = v.vehicle.id;
        st.vstate = v;
        const p = d.proposal;
        if (p) Object.assign(p, { vehicle: v.vehicle, status: v.status, holder: v.holder, renter: v.renter, contract: v.contract });
        f.contractId = v.contract?.id || null;
        // Цена за сутки текущего договора — для продления и т. п.; новой брони (другой клиент) она не подходит
        if (!f.perDay && v.contract?.perDay && f.kind !== 'booking') f.perDay = v.contract.perDay;
        f.equipment = (v.contract?.equipment || []).map((e) => e.given);
        if (!f.mileage && v.vehicle?.mileage) f.mileage = String(v.vehicle.mileage);
        if (f.expense) f.expense.vehicleId = f.vehicleId;
        if (f.income) Object.assign(f.income, { vehicleId: f.vehicleId, contractId: f.contractId });
        st.dirty = true;
        scheduleSave();
        render();
        if (d.hint === 'booking') bookingQuote();
      } catch { /* без подсказки */ }
    }

    /** Убрать выбранное в «С кем»: технику (и её договор) или клиента */
    function unpick(what) {
      const f = st.draft?.form;
      if (!f) return;
      if (what === 'vehicle') {
        Object.assign(f, { vehicleId: null, contractId: null });
        delete f.combo;
        if (f.expense) f.expense.vehicleId = null;
        if (f.income) Object.assign(f.income, { vehicleId: null, contractId: null });
        const p = st.draft.proposal;
        if (p) Object.assign(p, { vehicle: null, holder: null, renter: null, contract: null, status: null });
        st.vstate = null;
        st.vq = '';
      } else {
        for (const k of CLIENT_KEYS) f[k] = k === 'clientRead' ? null : '';
        f.clientId = null;
        st.clientEdit = false; st.clientTried = false; st.clientDupe = null;
      }
      st.dirty = true;
      scheduleSave();
      render();
    }

    /** Клиента нет в базе: ИИ читает его документы с фото черновика */
    function clientFromPhotos() {
      act('client', async () => {
        await flushNote();
        await flushSave();
        setDraft((await api('/op/draft/client', { body: { id: st.draft.id, lang: lang() } })).draft);
        // Прочитанное — в карточку: проверить, дописать телефон, поправить
        st.clientEdit = true; st.clientTried = false; st.clientDupe = null;
      });
    }

    /** Выбрали вид операции: черновик с этим видом (выбранное в «С кем» и поля остаются) */
    function setKind(hint) {
      act('save', async () => {
        if (!st.draft) st.pendingHint = hint;
        await ensureDraft();
        await flushSave();
        const form = { ...(st.draft.form || {}), kind: hint };
        setDraft((await api('/op/draft/update', { body: { id: st.draft.id, hint, form } })).draft);
      });
    }

    /* ---------------------------------------------------------- События */

    function onClick(event) {
      const el = event.target;
      if (el === dlg) { dlg.close(); return; }
      if (el.closest('[data-op-close]')) { dlg.close(); return; }
      const draftBtn = el.closest('[data-op-draft]');
      if (draftBtn) { act('load', () => openDraft(Number(draftBtn.dataset.opDraft))); return; }
      if (el.closest('[data-op-new]')) {
        stopPoll();
        act('load', async () => { await dropIfEmpty(true); resetSubject(); noDraft(); st.done = null; st.view = 'draft'; });
        return;
      }
      if (el.closest('[data-op-list]')) { stopPoll(); act('load', async () => { await dropIfEmpty(true); await loadList(); st.view = 'list'; noDraft(); }); return; }
      if (el.closest('[data-op-reload]')) { act('load', () => openDraft(st.draft.id)); return; }
      const hintBtn = el.closest('[data-op-hint]');
      if (hintBtn) { if (hintBtn.dataset.opHint && hintBtn.dataset.opHint !== st.draft?.hint) setKind(hintBtn.dataset.opHint); return; }
      const nocar = el.closest('[data-op-nocar]');
      if (nocar) {
        const f = st.draft.form || (st.draft.form = { kind: st.draft.hint });
        const now = f.expense?.noCar === nocar.dataset.opNocar ? null : nocar.dataset.opNocar;
        f.expense = { ...(f.expense || {}), noCar: now };
        st.carAsk = true;
        st.msg = null;
        st.dirty = true;
        scheduleSave();
        render();
        return;
      }
      const vpick = el.closest('[data-op-vpick]');
      if (vpick) {
        if (st.draft?.form) delete st.draft.form.combo;
        pickVehicle(Number(vpick.dataset.opVpick));
        return;
      }
      // Агент выбрал комбо: бронь — на первую машину, куски по датам — в форму (как бронь по заявке с комбо)
      const agc = el.closest('[data-op-agcombo]');
      if (agc) {
        const c = st.agFree?.combos?.[Number(agc.dataset.opAgcombo)];
        const f = st.draft?.form;
        if (c && f) {
          f.combo = c.segments.map(({ from, to, vehicleId, plate, model }) => ({ from, to, vehicleId, plate, model }));
          pickVehicle(c.segments[0].vehicleId);
        }
        return;
      }
      const un = el.closest('[data-op-unpick]');
      if (un) { unpick(un.dataset.opUnpick); return; }
      if (el.closest('[data-op-newclient]') || el.closest('[data-op-clientedit]')) {
        st.clientEdit = true;
        if (!st.draft.form) st.draft.form = { kind: st.draft.hint };
        if (el.closest('[data-op-newclient]')) Object.assign(st.draft.form, { clientId: null, clientRead: null });
        render();
        dlg.querySelector('[data-op-f="clientName"]')?.focus();
        return;
      }
      if (el.closest('[data-op-clientdone]')) { clientDone(); return; }
      // Телефон уже в базе: взять того клиента (документы из карточки остаются) или оставить новым
      if (el.closest('[data-op-dupeuse]')) {
        const dupe = st.clientDupe;
        if (dupe) Object.assign(st.draft.form, { clientId: dupe.clientId, clientName: dupe.name || st.draft.form.clientName, clientPhone: dupe.phone || st.draft.form.clientPhone });
        closeClientCard();
        return;
      }
      if (el.closest('[data-op-dupenew]')) { closeClientCard(); return; }
      if (el.closest('[data-op-clientcancel]')) { unpick('client'); return; }
      if (el.closest('[data-op-clientai]')) { clientFromPhotos(); return; }
      const del = el.closest('[data-op-photodel]');
      if (del) { act('save', async () => setDraft((await api('/op/draft/photo/delete', { body: { id: st.draft.id, index: Number(del.dataset.opPhotodel) } })).draft)); return; }
      if (el.closest('[data-op-run]')) {
        act('ai', async () => { await flushNote(); await flushSave(); setDraft((await api('/op/draft/recognize', { body: { id: st.draft.id, lang: lang() } })).draft); });
        return;
      }
      if (el.closest('[data-op-manual]')) { act('save', async () => { await flushSave(); setDraft((await api('/op/draft/manual', { body: { id: st.draft.id, kind: st.draft.hint, lang: lang() } })).draft); }); return; }
      if (el.closest('[data-op-issue]')) {
        // Выдача — дальше договор: данные с фото уже в нём, фото техники — в «Фото при выдаче»
        const d = st.draft;
        flushSave();
        dlg.close();
        ctx.newContractFromDraft(d);
        return;
      }
      if (el.closest('[data-op-cancel]')) {
        if (!window.confirm(t('op.cancelAsk'))) return;
        act('save', async () => { await api('/op/draft/cancel', { body: { id: st.draft.id } }); stopPoll(); noDraft(); await loadList(); st.view = st.drafts.length ? 'list' : 'draft'; });
        return;
      }
      const depOpt = el.closest('[data-op-depopt]');
      if (depOpt && st.draft?.proposal?.contract) {
        const c = st.draft.proposal.contract, f = st.draft.form;
        const o = (c.depositOptions || [])[Number(depOpt.dataset.opDepopt)];
        if (o) {
          // Взяли этот вариант залога: валюта и сумма возврата — по нему
          f.depChoice = { for: c.id, amount: o.amount, cur: o.cur };
          f.refundCur = o.cur;
          f.refundAuto = true;
          prefillRefund(st.draft.proposal, f);
          st.dirty = true; scheduleSave(); render();
        }
        return;
      }
      if (el.closest('[data-op-rentno]') && st.draft?.form) {
        st.draft.form.rentOpenNo = true;
        st.dirty = true; scheduleSave(); render();
        return;
      }
      const rowAdd = el.closest('[data-op-rowadd]');
      if (rowAdd) {
        const path = rowAdd.dataset.opRowadd;
        const list = getPath(st.draft.form, path) || [];
        // Повреждения — описание и сумма; удержания — ещё статья; доплата — статья и способ оплаты
        list.push(path === 'damages' ? { text: '', thb: '' } : { cat: '', thb: '', ...(path === 'extras' ? { method: '' } : {}), text: '' });
        setPath(st.draft.form, path, list);
        st.dirty = true; scheduleSave(); render();
        return;
      }
      const rowDel = el.closest('[data-op-rowdel]');
      if (rowDel) {
        const parts = rowDel.dataset.opRowdel.split('.');
        const i = Number(parts.pop());
        getPath(st.draft.form, parts.join('.'))?.splice(i, 1);
        st.dirty = true; scheduleSave(); render();
        return;
      }
      const openDoc = el.closest('[data-op-opendoc]');
      if (openDoc) { dlg.close(); ctx.openContract(Number(openDoc.dataset.opOpendoc)); return; }
      // Предоплата брони: ступень ①②③ — подставить сумму; причина, если меньше правил
      const ppStep = el.closest('[data-op-pp]');
      if (ppStep && st.draft?.form) {
        const f = st.draft.form;
        f.paid = ppStep.dataset.opPp || '0';
        if (amount(f.paid) > 0 && f.prepayReason === 'onsite') f.prepayReason = '';
        st.dirty = true; scheduleSave(); render();
        return;
      }
      // Убрать комбо: бронь станет обычной (одна машина на весь срок); цену пересчитаем по «Прайсу»
      if (el.closest('[data-op-combo-off]') && st.draft?.form) {
        const f = st.draft.form;
        delete f.combo;
        for (const k of ['total', 'perDay', 'deposit']) if (f[`${k}Auto`]) { f[k] = ''; }
        st.bookKey = null;
        st.dirty = true; scheduleSave(); render();
        return;
      }
      // «0 — оплатит при получении»: предоплата 0, причина — «Оплатит при получении»
      if (el.closest('[data-op-onsite]') && st.draft?.form) {
        const f = st.draft.form;
        if (onsite(f)) { f.paid = ''; f.prepayReason = ''; } else { f.paid = '0'; f.prepayReason = 'onsite'; }
        st.dirty = true; scheduleSave(); render();
        return;
      }
      // Агент: комиссия «% от аренды» или «Своя цена»
      const agm = el.closest('[data-op-agm]');
      if (agm && st.draft?.form) {
        const f = st.draft.form;
        f.agentPriceMode = agm.dataset.opAgm === 'own' ? 'own' : 'pct';
        // Своя цена — не ниже прайса: стартуем с прайса
        if (f.agentPriceMode === 'own' && st.bookQuote?.total && amount(f.total) < st.bookQuote.total) {
          f.total = String(st.bookQuote.total);
          const inpEl = dlg.querySelector('[data-op-f="total"]');
          if (inpEl) inpEl.value = f.total;
        }
        st.dirty = true; scheduleSave(); agentDisc(); bookInfo();
        return;
      }
      const hm = el.closest('[data-op-hm]');
      if (hm && st.draft?.form) {
        st.draft.form.helmetMode = hm.dataset.opHm;
        st.dirty = true; scheduleSave(); render();
        if (hm.dataset.opHm === 'own') dlg.querySelector('[data-op-f="helmetPrice"]')?.focus();
        return;
      }
      const hfr = el.closest('[data-op-hfr]');
      if (hfr && st.draft?.form) {
        st.draft.form.helmetFreeReason = hfr.dataset.opHfr;
        st.dirty = true; scheduleSave(); render();
        if (hfr.dataset.opHfr === 'other') dlg.querySelector('[data-op-f="helmetFreeNote"]')?.focus();
        return;
      }
      const ppReason = el.closest('[data-op-ppr]');
      if (ppReason && st.draft?.form) {
        st.draft.form.prepayReason = ppReason.dataset.opPpr;
        st.dirty = true; scheduleSave(); prepayBox();
        if (ppReason.dataset.opPpr === 'other') dlg.querySelector('[data-op-f="prepayComment"]')?.focus();
        return;
      }
      // «📚 Правила» → раздел «Деньги» (черновик сохранён — вернуться можно из «＋ Операция»)
      if (el.closest('[data-op-rules]')) { flushSave().finally(() => { dlg.close(); ctx.openRules?.('money'); }); }
    }

    function onInput(event) {
      const el = event.target;
      if (el.matches('[data-op-vq]')) {
        st.vq = el.value;
        const list = dlg.querySelector('[data-op-vlist]');
        if (list) list.innerHTML = vehicleItems(st.draft?.hint);
        return;
      }
      if (el.matches('[data-op-carq]')) {
        st.carQ = el.value;
        const list = dlg.querySelector('[data-op-carlist]');
        if (list) list.innerHTML = carHits();
        return;
      }
      if (el.matches('[data-op-note]')) {
        st.note = el.value;
        clearTimeout(noteTimer);
        noteTimer = setTimeout(flushNote, 800);
        return;
      }
      // Черновик без формы (открыт заново, ничего ещё не вводили): поле — первое, форма начинается с него
      if (el.dataset.opF && st.draft && !st.draft.form && st.draft.hint) st.draft.form = { kind: st.draft.hint };
      if (el.dataset.opF && st.draft?.form && el.tagName !== 'SELECT' && el.type !== 'checkbox' && el.type !== 'radio') {
        setPath(st.draft.form, el.dataset.opF, readControl(el));
        el.classList.remove('op-unsure');
        st.dirty = true;
        scheduleSave();
        if (['newTo', 'perDay'].includes(el.dataset.opF)) extendInfo();
        if (/^deductions\.\d+\.thb$/.test(el.dataset.opF)) { syncRefund(); depositInfo(); }
        if (el.dataset.opF === 'refundAmount') st.draft.form.refundAuto = false;
        if (['total', 'perDay', 'deposit'].includes(el.dataset.opF) && st.draft.form.kind === 'booking') st.draft.form[`${el.dataset.opF}Auto`] = false;
        if (el.dataset.opF === 'perDay' && st.draft.form.kind === 'booking') bookPerDay();
        if (el.dataset.opF === 'total' && st.draft.form.kind === 'booking') bookTotalToDay();
        if (el.dataset.opF === 'deliveryFee' && st.draft.form.kind === 'booking') { st.draft.form.deliveryFeeAuto = false; const h = dlg.querySelector('[data-op-feehint]'); if (h) h.textContent = feeHint(st.draft.form); }
        if (el.dataset.opF === 'deliveryTime' && st.draft.form.kind === 'booking') { bookDelivery(); bookInfo(); }
        if (el.dataset.opF === 'returnFee' && st.draft.form.kind === 'booking') { st.draft.form.returnFeeAuto = false; const h = dlg.querySelector('[data-op-rethint]'); if (h) h.textContent = retHint(st.draft.form); }
        if (el.dataset.opF === 'returnTime' && st.draft.form.kind === 'booking') { bookReturn(); bookInfo(); }
        if (['total', 'paid', 'perDay', 'deposit', 'deliveryFee', 'returnFee', 'helmetPrice', 'helmetFreeNote'].includes(el.dataset.opF)) bookInfo();
        // Предоплата: другая сумма или телефон клиента — пересчитать по правилам; другая предоплата — причина
        if (['total', 'perDay', 'clientPhone'].includes(el.dataset.opF) && st.draft.form.kind === 'booking') { clearTimeout(ppTimer); ppTimer = setTimeout(loadPrepay, 500); }
        if (el.dataset.opF === 'paid' && st.draft.form.kind === 'booking') {
          const f = st.draft.form;
          const had = dlg.querySelector('[data-op-f="payMethod"]') !== null;
          if (amount(f.paid) > 0 && f.prepayReason === 'onsite') f.prepayReason = '';
          // Способ оплаты нужен только при предоплате больше 0 — поле появляется и пропадает
          if (had !== amount(f.paid) > 0) { render(); dlg.querySelector('[data-op-f="paid"]')?.focus(); } else { prepayBox(); dlg.querySelector('[data-op-onsite]')?.classList.toggle('active', onsite(f)); }
        }
        if (['bookFrom', 'bookTo'].includes(el.dataset.opF)) { if (st.draft.form.kind === 'booking') { bookPerDay(); bookInfo(); } clearTimeout(quoteTimer); quoteTimer = setTimeout(bookingQuote, 400); }
        // Агент выбирает даты до техники — список свободной на эти даты
        if (['bookFrom', 'bookTo'].includes(el.dataset.opF) && external() && st.draft.form.kind === 'booking' && !st.draft.form.vehicleId) { clearTimeout(freeTimer); freeTimer = setTimeout(loadAgentFree, 350); }
        if (el.dataset.opF === 'total' && external() && st.draft.form.kind === 'booking') agentDisc();
        if (el.dataset.opF === 'clientPhone' && !st.clientEdit) updateGate();
      }
    }

    /** Кнопки «Распознать», «Заполнить вручную», «Подтвердить» — по выбранному в «С кем», без перерисовки */
    function updateGate() {
      const d = st.draft;
      if (!d || !dlg) return;
      const f = d.form || {};
      const ready = subjectReady(d.hint, f);
      const run = dlg.querySelector('[data-op-run]');
      if (run) run.disabled = Boolean(st.busy) || !ready || !(d.photos.length || d.note);
      for (const sel of ['[data-op-manual]', '[data-op-issue]', '[data-op-form] button[type=submit]']) {
        const b = dlg.querySelector(sel);
        if (b) b.disabled = Boolean(st.busy) || !ready;
      }
      const need = dlg.querySelector('[data-op-need]');
      if (need) { need.hidden = ready; need.textContent = `⬆️ ${t(needKey(d.hint, f))}`; }
    }

    /** Продление: сколько суток и сколько к доплате — без перерисовки формы */
    function extendInfo() {
      const box = dlg?.querySelector('[data-op-extinfo]');
      const f = st.draft?.form;
      const pr = st.draft?.proposal;
      const end = pr?.contract?.to ? String(pr.contract.to).slice(0, 10) : pr?.holder?.kind === 'rent' && pr.holder.to ? String(pr.holder.to).slice(0, 10) : '';
      if (!box || !f) return;
      const days = end && /^\d{4}-\d{2}-\d{2}$/.test(f.newTo || '') ? Math.round((Date.parse(`${f.newTo}T00:00:00Z`) - Date.parse(`${end}T00:00:00Z`)) / 86400000) : null;
      const auto = days > 0 && Number(f.perDay) > 0 ? days * Number(f.perDay) : null;
      box.textContent = days > 0 ? t('op.extInfo', { days, sum: auto ? ctx.money(auto) : '—' }) : t('op.extHint');
      const extra = dlg.querySelector('[data-op-f="extraPrice"]');
      if (extra) extra.placeholder = auto ? ctx.money(auto) : '฿';
    }

    /** Набранное «Что произошло» → на сервер. Пока не сохранено, текст лежит в st.note и переживает перерисовку окна */
    async function flushNote() {
      clearTimeout(noteTimer);
      if (st.note == null) return;
      const note = st.note.trim();
      if ((st.draft?.note || '') === note) { st.note = null; return; }
      const { id } = await ensureDraft();
      try {
        const saved = (await api('/op/draft/update', { body: { id, note } })).draft;
        if (st.draft?.id !== id) return;
        // Поля, которые ещё не ушли на сервер, ответом не затираем
        if (st.dirty) saved.form = st.draft.form;
        setDraft(saved);
        if (st.note?.trim() === note) st.note = null;
      } catch { /* в следующий раз */ }
      const run = dlg.querySelector('[data-op-run]');
      if (run) run.disabled = Boolean(st.busy) || !subjectReady(st.draft.hint, st.draft.form || {}) || !(st.draft.photos.length || st.draft.note);
    }

    function onChange(event) {
      const el = event.target;
      if (el.matches('[data-op-files]')) {
        const files = [...el.files];
        const then = el.dataset.opThen;
        el.value = '';
        // «Клиент с фото», а фото ещё не было: сначала загрузить, потом ИИ читает документы
        if (files.length) addFiles(files).then(() => { if (then === 'client' && st.draft?.photos?.length) clientFromPhotos(); });
        return;
      }
      if (el.dataset.opF && st.draft && !st.draft.form && st.draft.hint) st.draft.form = { kind: st.draft.hint };
      if (el.dataset.opF && st.draft?.form && (el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'radio')) {
        const value = readControl(el);
        setPath(st.draft.form, el.dataset.opF, value);
        st.dirty = true;
        scheduleSave();
        if (el.dataset.opVehicle !== undefined) vehicleChanged(el.dataset.opF, value);
        if (el.dataset.opF === 'depositCur') bookInfo();
        // Валюта возврата: в другой валюте удержания в ฿ уходят в «Доплату клиента», сумма — заново (если не правили)
        if (el.dataset.opF === 'refundCur') render();
        if (el.dataset.opF === 'handover') bookDelivery();
        if (el.dataset.opF === 'returnPickup') { bookReturn(); bookInfo(); }
        // Статья: зарплата и переработка — другие поля (сотрудник вместо техники и «Поставщика»)
        if (el.dataset.opRerender !== undefined) render();
      }
    }

    // Подтвердить
    /** Предупреждение сервера перед сохранением: продление на чужую бронь, залога возвращают больше взятого */
    function warnLine(w) {
      const cash = (n, cur) => (cur === 'THB' ? ctx.money(n) : `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(n)} ${cur}`);
      return t(`op.warn.${w.code}`, w.code === 'refund_over' ? { refund: cash(w.refund, w.refundCur), taken: cash(w.taken, w.takenCur) }
        : { from: dm(w.from), to: w.to ? dm(w.to) : '…', client: w.client ? ` · ${w.client}` : '', newTo: dm(st.draft?.form?.newTo) });
    }

    function onSubmit(event) {
      if (!event.target.matches?.('#op-dialog [data-op-form]')) return;
      event.preventDefault();
      // Уже отправлено — второй раз не жмём (повтор сервер всё равно не выполнит)
      if (st.busy) return;
      clearTimeout(saveTimer);
      const form = event.target;
      // Сотрудник, подставленный по имени, — в форму (его не выбирали руками)
      const staffSel = form.querySelector('[data-op-staff]');
      if (staffSel?.value) setPath(st.draft.form, 'expense.staffId', Number(staffSel.value));
      // Обязательное в расходе: способ оплаты, а у зарплаты — сотрудник
      const missing = (form.querySelector('[data-op-method]') && !form.querySelector('[data-op-method]').value && 'method_required')
        || (staffSel && !staffSel.value && 'payee_required')
        || (form.querySelector('[data-op-what]') && st.draft.form?.expense?.category === 'personal' && !stepNote() && !form.querySelector('[data-op-what]').value.trim() && 'note_required');
      // В ремонт — без даты «до» не сохраняем
      if (st.draft.form?.kind === 'service' && st.draft.form?.action === 'to_repair' && !st.draft.form?.repairUntil) {
        st.repairTried = true;
        st.msg = { kind: 'error', text: t('fs.err.repairUntil') };
        render();
        dlg.querySelector('[data-op-until]')?.focus();
        return;
      }
      // Бронь: обязательные поля (сумма, залог, как заплатит, как получит; доставка — цена, время, адрес)
      if (st.draft.form?.kind === 'booking') {
        const miss = bookMissing(st.draft.form);
        if (miss) {
          st.bookTried = true;
          st.msg = { kind: 'error', text: t(`op.err.bk_${miss}`) };
          render();
          dlg.querySelector(`[data-op-f="${miss}"]`)?.focus();
          return;
        }
        // «Своя цена» агента — не ниже прайса
        const fa = st.draft.form;
        if (external() && fa.agentPriceMode === 'own' && st.bookQuote?.total && amount(fa.total) < st.bookQuote.total) {
          st.bookTried = true;
          st.msg = { kind: 'error', text: t('op.err.agent_own_below_list') };
          render();
          dlg.querySelector('[data-op-f="total"]')?.focus();
          return;
        }
        const hmMiss = helmetMissing(st.draft.form);
        if (hmMiss) {
          st.bookTried = true;
          st.msg = { kind: 'error', text: t(`op.err.${hmMiss}`) };
          render();
          dlg.querySelector('[data-op-hm]')?.scrollIntoView?.({ block: 'center' });
          return;
        }
        const pp = prepayMissing(st.draft.form);
        if (pp) {
          st.bookTried = true;
          st.msg = { kind: 'error', text: t(`op.err.${pp}`) };
          render();
          if (pp === 'prepay_comment_required') dlg.querySelector('[data-op-f="prepayComment"]')?.focus();
          else dlg.querySelector('[data-op-prepay]')?.scrollIntoView?.({ block: 'center' });
          return;
        }
      }
      // Ремонт без стоимости — расхода нет, способ оплаты не нужен
      const hasCost = Number(String(st.draft.form?.expense?.amount || '').replace(/[\s,]/g, '')) > 0;
      if (missing && (st.draft.form?.kind !== 'service' || hasCost)) {
        if (missing === 'note_required') st.whatTried = true;
        st.msg = { kind: 'error', text: t(`op.err.${missing}`) };
        render();
        dlg.querySelector({ method_required: '[data-op-method]', payee_required: '[data-op-staff]', note_required: '[data-op-what]' }[missing])?.focus();
        return;
      }
      act('apply', async () => {
        clearTimeout(noteTimer);
        const body = { id: st.draft.id, form: st.draft.form, note: stepNote() };
        // Налог или страховка без машины — показать выбор номера и отметки прямо в форме
        const send = (b) => api('/op/draft/apply', { body: b }).catch((err) => {
          if (err.code === 'car_required') { st.carAsk = true; st.carTried = true; setTimeout(() => { const box = dlg.querySelector('[data-op-carq]'); box?.scrollIntoView({ block: 'center' }); box?.focus(); }, 0); }
          throw err;
        });
        let r;
        try {
          r = await send(body);
        } catch (err) {
          // Такая же операция уже есть за сутки, продление на чужую бронь, залога больше взятого — спросить
          if (!['duplicate', 'warning'].includes(err.code)) throw err;
          const d = err.data?.duplicate;
          const warns = (err.data?.warnings || []).map(warnLine);
          const ask = d ? t('op.dupAsk', { no: d.no || '', time: ctx.dateTime(d.at), by: d.by || '' }) : t('op.warn.ask');
          if (!window.confirm([...warns, ask].join('\n\n'))) {
            st.msg = { kind: 'ok', text: t(warns.length ? 'op.warn.kept' : 'op.dupKept') };
            return;
          }
          r = await send({ ...body, force: true });
        }
        st.done = r.done;
        stopPoll();
        noDraft();
        await loadList();
        ctx.onApplied?.(r);
      });
    }
    document.addEventListener('submit', onSubmit, true);

    /** Сколько у меня открытых операций — для значка на кнопке */
    async function count() {
      try {
        const r = await api('/op/drafts');
        st.drafts = r.drafts;
        st.allowed = r.allowed;
        st.payees = r.payees || [];
        st.couriers = r.couriers || [];
        st.ownRentals = r.ownRentals || null;
        st.payCats = r.payCats || st.payCats;
        // На значке — только начатые операции (пустые не считаем)
        return r.drafts.filter((d) => d.filled !== false).length;
      } catch {
        return 0;
      }
    }

    /**
     * Бронь из «Парка» (статус «Бронь»): сразу форма брони — техника, даты и клиент уже
     * подставлены, остаётся сумма и предоплата
     */
    async function openBooking(prefill = {}) {
      ensureDialog();
      st.open = true;
      st.msg = null;
      st.done = null;
      st.bookQuote = null; st.bookFree = null; st.bookOthers = null; st.agFree = null; st.prepay = null; st.ppKey = null;
      st.bookTried = false;
      st.whatTried = false;
      if (!dlg.open) dlg.showModal();
      st.view = 'draft';
      noDraft();
      resetSubject();
      st.pendingHint = 'booking';
      render();
      await act('save', async () => {
        await ensureDraft();
        setDraft((await api('/op/draft/manual', { body: { id: st.draft.id, kind: 'booking' } })).draft);
        const f = st.draft.form;
        // requestId — бронь из карточки заявки: заявка перейдёт на этап «Бронь»
        // Из заявки: куда и к какому времени доставить (со слов клиента боту или с сайта)
        for (const k of ['vehicleId', 'bookFrom', 'bookTo', 'clientName', 'clientPhone', 'requestId', 'handover', 'deliveryAddress', 'deliveryTime']) if (prefill[k]) f[k] = prefill[k];
        // Комбо из заявки: куски на 2–3 машинах (первая машина брони — первый кусок)
        if (Array.isArray(prefill.combo) && prefill.combo.length >= 2) f.combo = prefill.combo.map(({ from, to, vehicleId, plate, model }) => ({ from, to, vehicleId, plate, model }));
        st.dirty = true;
        await flushSave();
      });
      if (prefill.vehicleId) await vehicleChanged('vehicleId', Number(prefill.vehicleId));
    }

    /** Сразу пустая форма нужной операции (кнопки рабочего места в «Игре»); выдача — через договор */
    /** prefill.vehicleId — техника уже выбрана (кнопка в карточке машины в «Игре»);
     *  prefill.contractId и prefill.form — из карточки аренды или сервиса (договор, что сделано, статья расхода) */
    async function openKind(kind, prefill = {}) {
      if (kind === 'booking') return openBooking(prefill);
      if (!ctx.mayOp(kind) || kind === 'issue') return open();
      ensureDialog();
      st.open = true;
      st.msg = null;
      st.done = null;
      if (!dlg.open) dlg.showModal();
      st.view = 'draft';
      noDraft();
      resetSubject();
      st.pendingHint = kind;
      render();
      await act('save', async () => {
        await ensureDraft();
        setDraft((await api('/op/draft/manual', { body: { id: st.draft.id, kind } })).draft);
        const vid = Number(prefill.vehicleId) || 0;
        const f = st.draft.form;
        for (const [k, v] of Object.entries(prefill.form || {})) {
          f[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...(f[k] || {}), ...v } : v;
        }
        if (vid) {
          f.vehicleId = vid;
          if (f.expense) f.expense.vehicleId = vid;
          if (f.income) f.income.vehicleId = vid;
        }
        if (vid || prefill.form) {
          st.dirty = true;
          await flushSave();
        }
      });
      if (Number(prefill.vehicleId)) await vehicleChanged('vehicleId', Number(prefill.vehicleId), Number(prefill.contractId) || 0);
    }

    return { open, openBooking, openKind, count, isOpen: () => st.open };
  }

  window.STAFF_OP = { create };
})();
