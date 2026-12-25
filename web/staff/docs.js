/*
 * Вкладка «Документы»: договор аренды (клиент, техника, даты, выдача, оплата),
 * к нему — фото при выдаче, квитанции, акт возврата, дополнения. Каждый
 * документ — PDF (печать), подпись пальцем на экране или по ссылке клиенту,
 * отправка PDF клиенту в WhatsApp. Сервер — documents.js. Тексты — i18n (dc.*).
 */
(function () {
  'use strict';

  const FUEL = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  const KIND_ICON = { contract: '📄', photos: '📷', return: '↩️', receipt: '🧾', addendum: '➕' };

  function create(ctx) {
    const { api, t, esc } = ctx;
    const st = { view: 'list', group: null, list: null, q: '', failed: false, id: null, one: null, pre: null, form: null, msg: null, busy: false, sub: null, photoCaption: 'front', ai: { files: [], busy: false, result: null, error: null }, bookings: [] };
    const uiLang = () => (['ru', 'th'].includes(ctx.lang()) ? ctx.lang() : 'en');
    const label = (x) => (x ? x[uiLang()] || x.en || '' : '');
    const dmy = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '');
    const dt = (v) => (v ? `${dmy(v.slice(0, 10))} ${v.slice(11, 16)}` : '');
    // 0 ฿ — тоже цена (бесплатно своим), не «—»
    const money = (n) => (n === 0 ? '0 ฿' : n ? ctx.money(n) : '—');
    const canEdit = () => Boolean(st.list?.canEdit);
    // Ошибка ИИ — ещё и его ответ (по нему видно, что не так: фото, запрос, ключ)
    const aiDetail = (err) => (String(err?.code || '').startsWith('ai_') && err?.data?.detail ? ` ${t('dc.err.ai_detail')}: «${err.data.detail}»` : '');
    const errText = (err) => {
      const own = t(`dc.err.${err?.code}`);
      return (own === `dc.err.${err?.code}` ? t('dc.err.failed') : own) + aiDetail(err);
    };
    const days = (from, to) => (from && to && to.slice(0, 10) >= from.slice(0, 10)
      ? Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86400000) + 1 : '');

    /**
     * Согласованная цена аренды (st.agreed): { src: 'booking' | 'group', days, base, at, now }.
     * Бронь из портала — прайс на день брони; черновик из отчёта группы — сумма из отчёта.
     * Пока число дней то же, новый прайс её не подменяет (now — сколько было бы по текущему).
     */
    function agreedOf(d) {
      const pf = d?.priceFrom;
      if (pf && Number(pf.base) > 0 && Number(pf.days) > 0) return { ...pf };
      if (d?.group && Number(d.baseTotal) > 0 && days(d.from, d.to)) return { src: 'group', vehicleId: d.vehicleId || null, days: days(d.from, d.to), base: Number(d.baseTotal), at: null, now: null };
      return null;
    }
    // Та же машина и то же число дней — цена остаётся согласованной
    const agreedHolds = (form) => Boolean(st.agreed && (!st.agreed.vehicleId || String(st.agreed.vehicleId) === String(form.elements.vehicleId.value))
      && Number(days(form.elements.from.value, form.elements.to.value)) === Number(st.agreed.days));
    /** Строка под ценой: «🔒 Цена брони от 16.12 — прайс до изменения…» или «📥 Цена из отчёта группы…» */
    function agreedNote(a) {
      if (!a) return '';
      const now = a.now && a.now !== a.base ? t('dc.agreed.now', { now: money(a.now) }) : '';
      if (a.src === 'booking') return a.now && a.now !== a.base ? `🔒 ${t('dc.agreed.booking', { date: dmy(a.at || '').slice(0, 5) })} ${now}` : '';
      return `📥 ${t('dc.agreed.group', { total: money(a.base) })}${now ? ` ${now}` : ''}`;
    }

    /* ------------------------------------------------------------ Данные */

    async function load() {
      try {
        const [list, pre] = await Promise.all([api(`/docs${st.q ? `?q=${encodeURIComponent(st.q)}` : ''}`), st.pre ? st.pre : api('/docs/prefill')]);
        Object.assign(st, { list, pre, failed: false });
        if (st.view === 'edit' && st.id) await loadOne(st.id, false);
      } catch {
        st.failed = true;
      }
      ctx.rerender();
    }

    async function loadOne(id, rerender = true) {
      st.one = await api(`/docs/one?id=${id}`);
      st.id = st.one.contract.id;
      st.form = { ...st.one.contract.data, lang: st.one.contract.lang };
      st.agreed = agreedOf(st.form);
      if (rerender) ctx.rerender();
    }

    function backToList() {
      st.view = 'list'; st.id = null; st.one = null; st.sub = null; st.msg = null;
      refreshList().then(() => ctx.rerender());
    }

    /** Новый договор; prefill — из «Парка» (техника, даты) или из карточки клиента (клиент) */
    function openNew(prefill = {}) {
      if (st.view !== 'edit') ctx.pushStep?.();
      const now = new Date(Date.now() + 7 * 3600000).toISOString();
      st.view = 'edit';
      st.id = null;
      st.one = null;
      st.sub = null;
      st.msg = null;
      st.quoteNote = null;
      st.agreed = null;
      st.bookings = [];
      resetAi();
      st.form = { lang: uiLang() === 'ru' ? 'ru' : 'en', from: `${now.slice(0, 10)}T12:00`, to: '', equipment: null, fuel: 4, ...prefill, renter: { ...(prefill.renter || {}) } };
      Object.keys(st.form).forEach((k) => { if (st.form[k] === undefined) delete st.form[k]; });
      if (!st.form.from) st.form.from = `${now.slice(0, 10)}T12:00`;
      // Техника уже выбрана — подставим её данные и цену, как только форма появится
      st.pendingQuote = Boolean(prefill.vehicleId);
      // Из карточки заявки без брони — клиент, даты и язык из заявки
      st.pendingRequest = prefill.requestId && !prefill.vehicleId ? prefill.requestId : null;
      ctx.rerender();
    }

    /* ------------------------------------------------------------ Список */

    function statusPills(d) {
      const pills = [];
      pills.push(d.signed.renter ? `<span class="pill pill--free">✍️ ${esc(t('dc.signedClient'))}</span>` : `<span class="pill">${esc(t('dc.notSigned'))}</span>`);
      if (d.sentAt) pills.push(`<span class="pill pill--reserve">💬 ${esc(t('dc.sent'))}</span>`);
      return pills.join(' ');
    }

    /* ------------------------------------------------- Договоры из отчётов группы */

    const missText = (list) => (list || []).map((k) => t(`dc.grp.miss.${k}`)).join(', ');
    /** «📥 из группы» и «нет данных: …» на карточке договора */
    function groupPills(g) {
      if (!g) return '';
      const miss = (g.missing || []).filter((k) => k !== 'deposit_choice' || g.depositOptions);
      return `<span class="pill pill--reserve">📥 ${esc(t('dc.grp.badge'))}</span> ${g.closedAt ? `<span class="pill">↩️ ${esc(t('dc.grp.closed'))}</span> ` : ''}${miss.length && !g.manual ? `<span class="pill pill--warn">⚠ ${esc(t('dc.grp.noData'))}: ${esc(missText(miss))}</span> ` : ''}`;
    }

    const depOpt = (o) => depText(o.amount, o.cur);
    /** В открытом договоре: откуда он, чего не было в отчёте, залог на выбор, составной залог */
    function groupBanner(c) {
      const g = c.group;
      if (!g) return '';
      const miss = (g.missing || []).filter((k) => k !== 'deposit_choice');
      return `<div class="dc-group">
        <p>📥 <b>${esc(t('dc.grp.from'))}</b> ${esc(t(`dc.grp.src.${g.from || 'group'}`))} · ${esc(t(g.kind === 'rent' ? 'dc.grp.kindRent' : 'dc.grp.kindBooking'))}${g.manual ? ` · ✎ ${esc(t('dc.grp.edited'))}` : ''}</p>
        ${miss.length ? `<p>⚠ ${esc(t('dc.grp.noData'))}: <b>${esc(missText(miss))}</b> — ${esc(t('dc.grp.fillHint'))}</p>` : ''}
        ${g.depositOptions ? `<p>🔐 ${esc(t('dc.grp.depOptions'))}: ${g.depositOptions.map((o) => `<b>${esc(depOpt(o))}</b>`).join(` ${esc(t('dc.grp.or'))} `)}</p>` : ''}
        ${g.depositNote ? `<p>🔐 ${esc(t('dc.grp.depNote'))}: «${esc(g.depositNote)}»</p>` : ''}
        ${g.prepaidNote ? `<p>💳 ${esc(t('dc.grp.prepaidNote'))}: «${esc(g.prepaidNote)}»</p>` : ''}
        <p class="muted jr-small">${esc(t('dc.grp.noSend'))}</p>
      </div>`;
    }

    async function openGroup() {
      ctx.pushStep?.();
      st.view = 'group';
      st.group = null;
      st.msg = null;
      ctx.rerender();
      try { st.group = await api('/docs/group'); } catch (err) { st.group = { failed: true }; st.msg = { kind: 'error', text: errText(err) }; }
      ctx.rerender();
    }

    function renderGroup() {
      const g = st.group;
      const head = `<div class="dc-toolbar"><button type="button" class="btn btn--small" data-dc-back>← ${esc(t('dc.back'))}</button><h2 class="dc-title">📥 ${esc(t('dc.grp.title'))}</h2></div>
        ${st.msg ? `<p class="md-status is-${st.msg.kind}" role="status">${esc(st.msg.text)}</p>` : ''}`;
      if (!g) return `<div class="dc">${head}<div class="card empty">${esc(t('app.loading'))}</div></div>`;
      if (g.failed) return `<div class="dc">${head}</div>`;
      if (!g.ready) return `<div class="dc">${head}<div class="card empty">${esc(t('dc.grp.notReady'))}</div></div>`;
      const items = g.items || [];
      const row = (x) => `<div class="card dc-gitem">
        <div class="dc-card__head"><b>${esc(x.model)} · ${esc(x.plate)}</b><span class="pill ${x.kind === 'rent' ? 'pill--rent' : 'pill--reserve'}">${esc(t(x.kind === 'rent' ? 'dc.grp.kindRent' : 'dc.grp.kindBooking'))}</span></div>
        <div>${esc(dmy(x.from))}${x.to ? ` – ${esc(dmy(x.to))}` : ''} · ${esc(x.client || t('dc.noClient'))}</div>
        <div class="muted jr-small">${esc(t(`dc.grp.src.${x.src}`))}${x.extensions ? ` · ${esc(t('dc.grp.ext', { n: x.extensions }))}` : ''}</div>
        <div class="dc-pills">${(x.filled || []).map((k) => `<span class="pill pill--free">✓ ${esc(t(`dc.grp.have.${k}`))}</span>`).join(' ')}
          ${(x.missing || []).length ? `<span class="pill pill--warn">⚠ ${esc(t('dc.grp.noData'))}: ${esc(missText(x.missing))}</span>` : ''}</div>
        <div class="dc-actions"><button type="button" class="btn btn--small" data-dc-gcreate="${esc(x.ref)}"${st.busy ? ' disabled' : ''}>📄 ${esc(t('dc.grp.createOne'))}</button></div>
      </div>`;
      return `<div class="dc">${head}
        <section class="card dc-sec dc-gintro">
          <p>${esc(t('dc.grp.intro'))}</p>
          <p class="muted jr-small">${esc(t('dc.grp.noSend'))}</p>
          ${items.length ? `<div class="dc-actions"><button type="button" class="btn btn--primary" data-dc-gall${st.busy ? ' disabled' : ''}>📄 ${esc(t('dc.grp.createAll', { n: items.length }))}</button></div>` : `<p><b>✓ ${esc(t('dc.grp.none'))}</b></p>`}
        </section>
        ${items.map(row).join('')}
        <section class="card dc-sec dc-gintro">
          <h3>⚙ ${esc(t('dc.grp.autoTitle'))}</h3>
          <label class="mk-check"><input type="checkbox" data-dc-gauto${g.settings?.auto ? ' checked' : ''}> ${esc(t('dc.grp.auto'))}</label>
          <p class="muted jr-small">${esc(t('dc.grp.autoHint'))}</p>
        </section>
      </div>`;
    }

    async function groupCreate(body) {
      if (st.busy) return;
      if (body.all && !window.confirm(t('dc.grp.confirmAll', { n: st.group?.items?.length || 0 }))) return;
      st.busy = true;
      ctx.rerender();
      try {
        const r = await api('/docs/group/create', { body });
        st.group = await api('/docs/group');
        st.msg = { kind: r.failed?.length ? 'error' : 'ok', text: t('dc.grp.created', { n: r.created }) + (r.failed?.length ? ` ${t('dc.grp.failed', { n: r.failed.length })}` : '') };
        refreshList().catch(() => {});
      } catch (err) {
        st.msg = { kind: 'error', text: errText(err) };
      }
      st.busy = false;
      ctx.rerender();
    }

    function renderList() {
      const l = st.list;
      const cards = l.contracts.map((c) => `
        <button type="button" class="card dc-card" data-dc-open="${c.id}">
          <div class="dc-card__head"><b>${esc(c.number)}</b><span class="muted jr-small">${esc(dmy(c.createdAt?.slice(0, 10)))}</span></div>
          <div>${esc(c.client || t('dc.noClient'))}${c.phone ? ` · <span class="muted">${esc(c.phone)}</span>` : ''}</div>
          <div class="muted">${esc(c.model || '')}${c.plate ? ` · ${esc(c.plate)}` : ''}${c.from ? ` · ${esc(dt(c.from))} – ${esc(dt(c.to))}` : ''}</div>
          <div class="dc-pills">${groupPills(c.group)}${c.discount ? `<span class="pill ${c.discount.status === 'pending' || c.discount.review === 'open' ? 'pill--reserve' : 'pill--free'}">${c.discount.status === 'pending' ? '⏳ ' : c.discount.review === 'open' ? '💸 ' : ''}−${esc(c.discount.percent)}%</span> ` : ''}${statusPills(c)}${c.children.map((x) => `<span class="pill">${KIND_ICON[x.kind]} ${esc(t(`dc.kind.${x.kind}`))}${x.kind === 'receipt' || x.kind === 'addendum' ? ` ${esc(x.number.replace(/^.*\//, '/'))}` : ''}</span>`).join(' ')}</div>
        </button>`).join('');
      return `<div class="dc">
        <div class="dc-toolbar">
          ${canEdit() ? `<button type="button" class="btn btn--primary" data-dc-new>＋ ${esc(t('dc.newContract'))}</button>` : ''}
          <input type="search" class="search" data-dc-search placeholder="${esc(t('dc.search'))}" value="${esc(st.q)}" autocomplete="off">
          ${l.canGroup ? `<button type="button" class="btn btn--small" data-dc-group>📥 ${esc(t('dc.grp.open'))}</button>` : ''}
        </div>
        ${l.pdfReady ? '' : `<p class="warn">${esc(t('dc.noPdf'))}</p>`}
        ${cards || `<div class="card empty">${esc(t('dc.empty'))}</div>`}
      </div>`;
    }

    /* ------------------------------------------------------------ Договор */

    const vehicleById = (id) => st.pre?.vehicles.find((v) => String(v.id) === String(id)) || null;
    const typeOf = (vehicleType) => (vehicleType === 'car' ? 'car' : 'bike');

    /** Список техники: filter — номер или модель; на даты нового договора — свободна или занята */
    function vehicleOptions(selected, filter = '', from = st.form?.from, to = st.form?.to) {
      const fq = String(filter || '').toLowerCase().replace(/\s+/g, ' ').trim();
      const fd = fq.replace(/\D/g, '');
      const nameOf = (v) => [v.brand, v.model].filter(Boolean).join(' ');
      const fits = (v) => !fq || nameOf(v).toLowerCase().includes(fq) || (fd.length >= 2 && String(v.plate).replace(/\D/g, '').includes(fd));
      // Выбранная остаётся в списке, даже если не подходит под поиск
      const match = (v) => fits(v) || String(v.id) === String(selected);
      const okDates = !st.id && from && to && to.slice(0, 10) >= from.slice(0, 10) && ctx.freeVehicles;
      const free = okDates ? new Set(ctx.freeVehicles(from.slice(0, 10), to.slice(0, 10)).map((x) => x.vehicleId)) : null;
      // Договор по брони: эта техника занята как раз этой бронью — не «занята»
      const ownBooking = st.form?.bookingOpId ? st.bookings.find((b) => b.opId === Number(st.form.bookingOpId))?.vehicleId : null;
      if (free && ownBooking) free.add(ownBooking);
      const mark = (v) => (!free ? '' : free.has(v.id) ? ' ✓' : ` · ${t('dc.busyOnDates')}`);
      const groups = ['car', 'motorcycle', 'scooter'].map((type) => {
        const list = st.pre.vehicles.filter((v) => (v.type || 'scooter') === type && match(v))
          .sort((a, b) => (free ? Number(free.has(b.id)) - Number(free.has(a.id)) : 0) || nameOf(a).localeCompare(nameOf(b)));
        if (!list.length) return '';
        return `<optgroup label="${esc(t(`dc.type.${type}`))}">${list.map((v) => `<option value="${v.id}"${String(v.id) === String(selected) ? ' selected' : ''}${fits(v) ? '' : ' data-kept'}>${esc(nameOf(v))} · ${esc(v.plate)}${esc(mark(v))}</option>`).join('')}</optgroup>`;
      }).join('');
      return `<option value="">${esc(t(fq && !groups ? 'dc.vehicleNoMatch' : 'dc.pickVehicle'))}</option>${groups}`;
    }

    /** Техника выбрана из «Парка»: модель, номер, цвет и VIN — строкой из карточки */
    function vehicleSummary(f) {
      const missing = [!f.color && t('dc.color').toLowerCase(), !f.vin && 'VIN'].filter(Boolean);
      return `🚗 <b>${esc(f.model || '')}</b> · ${esc(f.plate || '')}${f.color ? ` · ${esc(f.color)}` : ''}${f.vin ? ` · VIN ${esc(f.vin)}` : ''}
        ${missing.length ? `<span class="muted jr-small">${esc(t('dc.vMissing', { what: missing.join(', ') }))}</span>` : ''}
        ${canEdit() ? `<button type="button" class="link jr-small" data-dc-vedit>✎ ${esc(t('dc.vEdit'))}</button>` : ''}`;
    }
    function showVehicleSummary(form) {
      const sum = form.querySelector('[data-dc-vsum]');
      const fields = form.querySelector('[data-dc-vfields]');
      if (!sum || !fields) return;
      const picked = Boolean(form.elements.vehicleId.value);
      const g = (n) => form.elements[n]?.value || '';
      sum.innerHTML = picked ? vehicleSummary({ model: g('model'), plate: g('plate'), color: g('color'), vin: g('vin') }) : '';
      sum.hidden = !picked;
      fields.hidden = picked;
    }

    /** Перестроить список техники в форме (поиск, другие даты) — выбранная остаётся */
    function rebuildVehicles(form) {
      const sel = form?.elements.vehicleId;
      if (!sel) return [];
      sel.innerHTML = vehicleOptions(sel.value, form.querySelector('[data-dc-vfilter]')?.value || '', form.elements.from.value, form.elements.to.value);
      return [...sel.options].filter((o) => o.value && !o.hasAttribute('data-kept'));
    }

    function equipmentHtml(type, list) {
      const items = st.pre.equipment[type] || [];
      const byKey = new Map((list || []).map((e) => [e.key, e]));
      return items.map((it) => {
        const e = byKey.get(it.key);
        const on = e ? e.ok : !it.off;
        return `<label class="mk-check"><input type="checkbox" name="eq_${it.key}"${on ? ' checked' : ''}> ${esc(label(it))}
          ${it.key === 'helmets' ? `<input class="search dc-count" name="helmets" inputmode="numeric" value="${esc(e?.count ?? 2)}" aria-label="${esc(label(it))}">` : ''}</label>`;
      }).join('');
    }

    const fuelSelect = (name, value) => `<select class="search" name="${name}">${FUEL.map((f) => `<option value="${f}"${Number(value) === f ? ' selected' : ''}>${f}/8</option>`).join('')}</select>`;
    const inp = (name, value, attrs = '') => `<input class="search" name="${name}" value="${esc(value ?? '')}" ${attrs}>`;
    const fld = (labelText, control, cls = '') => `<label class="field ${cls}"><span>${esc(labelText)}</span>${control}</label>`;

    function contractForm() {
      const f = st.form;
      const v = vehicleById(f.vehicleId);
      const type = typeOf(v?.type || f.vehicleType);
      const requests = (ctx.requests() || []).filter((r) => !r.archived).slice(0, 40);
      const ro = canEdit() ? '' : ' disabled';
      return `<form class="card dc-form" data-dc-key="contract-${st.id || 'new'}" data-dc-form>
        <fieldset${ro}>
        <div class="dc-row">
          ${fld(t('dc.lang'), `<select class="search" name="lang"><option value="en"${f.lang === 'en' ? ' selected' : ''}>English + ไทย</option><option value="ru"${f.lang === 'ru' ? ' selected' : ''}>Русский + ไทย</option></select>`)}
          ${!st.id && requests.length ? fld(t('dc.fromRequest'), `<select class="search" name="requestId" data-dc-request><option value="">—</option>${requests.map((r) => `<option value="${r.id}"${String(r.id) === String(f.requestId) ? ' selected' : ''}>#${r.id} ${esc(r.clientName || '')} ${r.dateFrom ? `${esc(dmy(r.dateFrom))}–${esc(dmy(r.dateTo))}` : ''} ${esc(r.model || '')}</option>`).join('')}</select>`) : ''}
        </div>
        <h3>🚗 ${esc(t('dc.vehicle'))}</h3>
        <div class="dc-grid">
          ${canEdit() ? fld(`🔎 ${t('dc.vehicleSearch')}`, `<input class="search" type="search" data-dc-vfilter autocomplete="off" enterkeyhint="search" placeholder="${esc(t('dc.vehicleSearchHint'))}">`) : ''}
          ${fld(t('dc.vehicle'), `<select class="search" name="vehicleId" data-dc-vehicle>${vehicleOptions(f.vehicleId)}</select>`, canEdit() ? 'dc-span2' : 'dc-wide')}
        </div>
        <p class="dc-vsum" data-dc-vsum${v ? '' : ' hidden'}>${v ? vehicleSummary(f) : ''}</p>
        <input type="hidden" name="bookingOpId" value="${esc(f.bookingOpId || '')}">
        <div data-dc-booking>${bookingBox(f)}</div>
        <div data-dc-gnote></div>
        <div class="dc-grid" data-dc-vfields${v ? ' hidden' : ''}>
          ${fld(t('dc.model'), inp('model', f.model))}${fld(t('dc.plate'), inp('plate', f.plate))}
          ${fld(t('dc.color'), inp('color', f.color))}${fld('VIN', inp('vin', f.vin))}
        </div>
        <h3>📅 ${esc(t('dc.period'))}</h3>
        <div class="dc-grid">
          ${fld(t('dc.from'), inp('from', f.from, 'type="datetime-local" data-dc-dates'), 'dc-span2')}${fld(t('dc.to'), inp('to', f.to, 'type="datetime-local" data-dc-dates'), 'dc-span2')}
          ${fld(t('dc.pickupPlace'), inp('pickupPlace', f.pickupPlace, `placeholder="${esc(t('dc.placeHint'))}"`))}${fld(t('dc.returnPlace'), inp('returnPlace', f.returnPlace, `placeholder="${esc(t('dc.placeHint'))}"`))}
        </div>
        <h3>👤 ${esc(t('dc.client'))}</h3>
        ${canEdit() && ctx.pick ? ctx.pick.clientBox('dc-client', t('pick.client')) : ''}
        <div class="dc-grid">
          ${fld(t('dc.name'), inp('r_name', f.renter?.name, 'autocomplete="off"'), 'dc-wide')}
          ${fld(t('dc.passport'), inp('r_passport', f.renter?.passport))}${fld(t('dc.nationality'), inp('r_nationality', f.renter?.nationality))}
          ${fld(t('dc.license'), inp('r_license', f.renter?.license))}${fld(t('dc.phone'), inp('r_phone', f.renter?.phone, 'inputmode="tel" placeholder="+66 81 234 5678"'))}
          ${fld(t('dc.address'), inp('r_address', f.renter?.address), 'dc-wide')}
        </div>
        <h3>🔑 ${esc(t('dc.handover'))}</h3>
        <div class="dc-grid">
          ${fld(t('dc.mileage'), inp('mileage', f.mileage ?? v?.mileage ?? '', 'inputmode="numeric"'))}${fld(t('dc.fuel'), fuelSelect('fuel', f.fuel ?? 4))}
          ${(st.pre.couriers || []).length ? fld(`🛵 ${t('op.courier')}`, `<select class="search" name="courierId"><option value="">${esc(t('op.courierNone'))}</option>${st.pre.couriers
            .map((x) => `<option value="${x.id}"${String(x.id) === String(f.courierId ?? '') ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`, 'dc-wide') : ''}
        </div>
        <div class="dc-eq" data-dc-eq>${equipmentHtml(type, f.equipment)}</div>
        ${moneyBlock(f, type)}
        <p class="dc-prepaid" data-dc-prepaid${f.prepaid ? '' : ' hidden'}>${f.prepaid ? esc(t('dc.prepaidLine', { sum: money(f.prepaid) })) : ''}</p>
        <p class="muted jr-small" data-dc-quote>${esc(st.quoteNote || t('dc.priceHint'))}</p>
        ${canEdit() ? `<div class="dc-actions"><button type="submit" class="btn btn--primary">${esc(t(st.id ? 'dc.save' : 'dc.create'))}</button>
          ${st.id && st.one?.contract.signed.renter ? `<span class="muted jr-small">${esc(t('dc.resignNote'))}</span>` : ''}</div>` : ''}
        </fieldset>
      </form>`;
    }

    /* ------------------------------------------------------------ Скидка */

    const num = (v) => Number(String(v ?? '').replace(/[^\d.]/g, '')) || 0;
    const DEP_CURS = ['THB', 'USD', 'USDT', 'RUB', 'EUR'];
    const DEP_LABEL = { THB: '฿ THB', USD: '$ USD', USDT: '₮ USDT', RUB: '₽ RUB', EUR: '€ EUR' };
    const depText = (n, cur) => (!cur || cur === 'THB' ? money(n) : cur === 'RUB' ? `${n} ₽` : cur === 'USDT' ? `${n} USDT` : `${{ USD: '$', EUR: '€' }[cur] || ''}${n}`);
    const TRIPS = ['delivery', 'pickup'];
    const radioVal = (form, name) => form.querySelector(`input[name="${name}"]:checked`)?.value || '';
    const setRadio = (form, name, value) => { const r = form.querySelector(`input[name="${name}"][value="${value}"]`); if (r) r.checked = true; };
    // Старый договор (скидка в % или «минус сумма») открывается как «своя цена»
    const priceModeOf = (f) => f.priceMode || (f.discount ? 'custom' : 'full');
    const extraQty = (x) => (TRIPS.includes(x.key) ? 1 : Math.max(1, Math.min(20, Math.round(Number(x.qty) || 1))));
    const extrasTotal = (list) => list.reduce((s, x) => s + num(x.thb) * extraQty(x), 0);

    /**
     * Деньги договора: аренда по прайсу, доп. услуги (шлемы, доставка, забор, своё), полный прайс,
     * «Полный прайс» или «Своя цена» за всё (скидка от полного прайса, причина обязательна),
     * залог (฿ $ ₽ €, наличными или переводом — на чей счёт), оплата при выдаче и кто взял деньги
     */
    function moneyBlock(f, type) {
      const cfg = st.pre.discounts || { reasons: [], other: 'Другое', approvePct: 30 };
      const mode = priceModeOf(f);
      const custom = mode === 'custom' ? (f.customTotal ?? f.payTotal ?? f.total ?? '') : '';
      const reason = f.discount?.reason || '';
      const staff = st.pre.staff || [];
      const cashBy = f.cashBy ?? st.pre.me ?? '';
      const cur = f.depositCur || 'THB';
      const method = f.depositMethod || 'cash';
      const chip = (name, value, checked, label) => `<label class="dc-chip"><input type="radio" name="${name}" value="${esc(value)}"${checked ? ' checked' : ''} data-dc-money><span>${label}</span></label>`;
      // «Оплачено» считается само, пока его не поменяли руками (и после ошибки сохранения тоже)
      const autoPaid = f.paidAuto || f.paid === null || f.paid === undefined || f.paid === '';
      return `<h3>💰 ${esc(t('dc.money'))}</h3>
        <div class="dc-grid">
          ${fld(t('dc.days'), `<output class="dc-out" data-dc-days>${esc(days(f.from, f.to))}</output>`)}
          ${fld(t('dc.rentTariff'), inp('baseTotal', f.baseTotal ?? '', 'inputmode="numeric" data-dc-money'))}
        </div>
        <div class="dc-box" data-dc-extras>
          <p class="dc-sublbl">➕ ${esc(t('dc.extras'))}</p>
          <div data-dc-xrows></div>
          ${canEdit() ? `<div class="dc-xbtns" data-dc-xbtns>${extraButtons(type)}</div>` : ''}
          <textarea name="extrasJson" hidden>${esc(JSON.stringify(f.extras || []))}</textarea>
        </div>
        <div class="dc-box dc-price">
          <p class="dc-full">${esc(t('dc.fullPrice'))}: <b data-dc-full>—</b> <span class="muted jr-small" data-dc-fullparts></span></p>
          <div class="dc-chips">${chip('priceMode', 'full', mode === 'full', `💯 ${esc(t('dc.modeFull'))}`)}${chip('priceMode', 'custom', mode === 'custom', `✏️ ${esc(t('dc.modeCustom'))}`)}</div>
          <div data-dc-custom${mode === 'custom' ? '' : ' hidden'}>
            <div class="dc-grid">${fld(t('dc.customTotal'), inp('customTotal', custom, 'inputmode="numeric" data-dc-money'))}</div>
            <p class="dc-discbig" data-dc-discnote></p>
            <div data-dc-why>
              <p class="dc-sublbl">${esc(t('dc.discReason'))} *</p>
              <div class="dc-chips">${[...cfg.reasons, cfg.other].map((r) => chip('discReason', r, r === reason, r === cfg.other ? `✏️ ${esc(t('dc.reasonOwn'))}` : esc(window.trRu ? window.trRu(r) : r))).join('')}</div>
              <label class="field"><span data-dc-commentlbl>${esc(t('dc.discComment'))}</span>${inp('discComment', f.discount?.comment || '', 'maxlength="200" data-dc-money')}</label>
            </div>
          </div>
          <p class="dc-pay" data-dc-paytotal></p>
        </div>
        <p class="dc-sublbl">🔒 ${esc(t('dc.depositH'))}</p>
        <div class="dc-grid">
          ${fld(t('dc.depositAmount'), inp('deposit', f.deposit, 'inputmode="numeric" data-dc-money'))}
          ${fld(t('dc.depositCur'), `<select class="search" name="depositCur" data-dc-money>${DEP_CURS.map((c) => `<option value="${c}"${cur === c ? ' selected' : ''}>${DEP_LABEL[c]}</option>`).join('')}</select>`)}
          ${fld(t('dc.depositMethod'), `<select class="search" name="depositMethod" data-dc-money>${['cash', 'transfer'].map((m) => `<option value="${m}"${method === m ? ' selected' : ''}>${esc(t(`dc.depM.${m}`))}</option>`).join('')}</select>`)}
          <label class="field" data-dc-depto${method === 'transfer' ? '' : ' hidden'}><span>${esc(t('dc.depositTo'))} *</span>${inp('depositTo', f.depositTo || '', `maxlength="80" placeholder="${esc(t('dc.depositToHint'))}"`)}</label>
        </div>
        <p class="dc-sublbl">💵 ${esc(t('dc.payNow'))}</p>
        <div class="dc-grid">
          ${fld(t('dc.paid'), inp('paid', f.paid, `inputmode="numeric"${autoPaid ? ' data-auto="1"' : ''}`))}
          ${fld(t('dc.payMethod'), inp('payMethod', f.payMethod, `placeholder="${esc(t('dc.payHint'))}"`))}
          ${fld(t('dc.cashBy'), `<select class="search" name="cashBy"><option value="">— ${esc(t('dc.cashByIssuer'))}</option>${staff.map((x) => `<option value="${x.id}"${String(x.id) === String(cashBy) ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`)}
        </div>
        <p class="muted jr-small" data-dc-paidhint></p>`;
    }

    /** Кнопки доп. услуг: шлемы — только у байков; доставка, забор и «своё» — у всех */
    function extraButtons(type) {
      const pre = st.pre.extras?.presets || { helmet500: 500, helmet800: 800 };
      const keys = [...(type === 'car' ? [] : ['helmet500', 'helmet800', 'helmet']), 'delivery', 'pickup', 'own'];
      const label = {
        helmet500: `⛑ ${t('dc.x.helmet')} ${money(pre.helmet500)}`, helmet800: `⛑ ${t('dc.x.helmetFull')} ${money(pre.helmet800)}`,
        helmet: `⛑ ${t('dc.x.helmetOwn')}`, delivery: `🚚 ${t('dc.x.delivery')}`, pickup: `🔙 ${t('dc.x.pickup')}`, own: `＋ ${t('dc.x.own')}`
      };
      return keys.map((k) => `<button type="button" class="btn btn--small" data-dc-xadd="${k}">${esc(label[k])}</button>`).join('');
    }
    const xLabel = (x) => {
      const l = st.pre.extras?.labels?.[x.key];
      return l ? l[uiLang()] || l.en : x.key;
    };
    function readExtras(form) {
      try {
        const v = JSON.parse(form.elements.extrasJson?.value || '[]');
        return Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [];
      } catch { return []; }
    }
    /** Записать доп. услуги в форму (и в черновик формы) */
    function writeExtras(form, list) {
      const ta = form.elements.extrasJson;
      if (!ta) return;
      ta.value = JSON.stringify(list);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
    function drawExtras(form) {
      const box = form.querySelector('[data-dc-xrows]');
      if (!box) return;
      const list = readExtras(form);
      box.innerHTML = list.map((x, i) => {
        const trip = TRIPS.includes(x.key);
        return `<div class="dc-xrow" data-i="${i}">
          ${x.key === 'own' ? `<input class="search dc-xname" data-dc-x="text" value="${esc(x.text || '')}" maxlength="80" placeholder="${esc(t('dc.x.ownHint'))}">` : `<span class="dc-xname">${esc(xLabel(x))}</span>`}
          ${trip ? `<input class="search dc-xtime" type="time" step="900" data-dc-x="time" value="${esc(x.time || '')}" aria-label="${esc(t('dc.x.time'))}">` : ''}
          <input class="search dc-xthb" data-dc-x="thb" inputmode="numeric" value="${esc(x.thb ?? '')}" placeholder="฿" aria-label="${esc(t('dc.x.price'))}">
          ${trip ? '' : `<span class="muted">×</span><input class="search dc-xqty" data-dc-x="qty" inputmode="numeric" value="${esc(extraQty(x))}" aria-label="${esc(t('dc.x.qty'))}">`}
          <b class="dc-xsum">${esc(trip && !num(x.thb) ? t('dc.x.free') : money(num(x.thb) * extraQty(x)))}</b>
          ${canEdit() ? `<button type="button" class="link dc-del" data-dc-xdel="${i}" aria-label="${esc(t('dc.x.remove'))}">✖</button>` : ''}
        </div>`;
      }).join('') || `<p class="muted jr-small">${esc(t('dc.x.none'))}</p>`;
    }

    /** Цена доставки или забора по времени (из «Настроек»): днём — обычная, к открытию — ранняя, иначе — сверхурочная */
    const minutes = (hhmm) => { const m = /^(\d{1,2}):(\d{2})/.exec(hhmm || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
    function tripFee(time) {
      const p = st.pre.delivery;
      if (!p) return 0;
      const x = minutes(time);
      const h = p.hours || {};
      if (x === null) return p.day;
      if (x >= minutes(h.from) && x <= minutes(h.to)) return p.day;
      if (x >= minutes(h.open) && x < minutes(h.from)) return p.early;
      return p.overtime;
    }
    const timeOfField = (v) => (String(v || '').includes('T') ? String(v).split('T')[1].slice(0, 5) : '');
    /** Доставка и забор, цену которых не вписали руками: время по датам договора, цена по времени */
    function autoTrips(form) {
      const list = readExtras(form);
      let changed = false;
      for (const x of list) {
        if (!TRIPS.includes(x.key) || !x.auto) continue;
        if (!x.timeSet) {
          const tm = timeOfField(form.elements[x.key === 'delivery' ? 'from' : 'to']?.value);
          if (tm && tm !== x.time) { x.time = tm; changed = true; }
        }
        const fee = String(tripFee(x.time));
        if (fee !== String(x.thb ?? '')) { x.thb = fee; changed = true; }
      }
      if (changed) { writeExtras(form, list); drawExtras(form); }
    }

    function addExtra(form, key) {
      const list = readExtras(form);
      const pre = st.pre.extras?.presets || {};
      if (TRIPS.includes(key)) {
        if (list.some((x) => x.key === key)) {
          form.querySelector(`.dc-xrow[data-i="${list.findIndex((x) => x.key === key)}"] [data-dc-x="thb"]`)?.focus();
          return;
        }
        list.push({ key, thb: '', qty: 1, time: timeOfField(form.elements[key === 'delivery' ? 'from' : 'to']?.value), auto: true });
      } else if (pre[key]) {
        const same = list.find((x) => x.key === key);
        if (same) same.qty = Math.min(20, extraQty(same) + 1);
        else list.push({ key, thb: pre[key], qty: 1 });
      } else list.push({ key, text: '', thb: '', qty: 1 });
      writeExtras(form, list);
      drawExtras(form);
      recalc(form);
      const rows = form.querySelectorAll('.dc-xrow');
      const last = rows[rows.length - 1];
      if (key === 'own') last?.querySelector('[data-dc-x="text"]')?.focus();
      else if (key === 'helmet') last?.querySelector('[data-dc-x="thb"]')?.focus();
    }

    /** Сотрудник поправил строку доп. услуги: название, время, цену или количество */
    function updateExtra(el) {
      const form = el.closest('form');
      const i = Number(el.closest('[data-i]')?.dataset.i);
      const list = readExtras(form);
      const x = list[i];
      if (!x) return;
      const field = el.dataset.dcX;
      if (field === 'text') x.text = el.value.slice(0, 80);
      else if (field === 'qty') x.qty = Math.max(1, Math.min(20, Math.round(num(el.value)) || 1));
      else if (field === 'thb') { x.thb = String(el.value).replace(/[^\d]/g, ''); x.auto = false; }
      else if (field === 'time') { x.time = el.value; x.timeSet = true; }
      writeExtras(form, list);
      const sum = el.closest('.dc-xrow')?.querySelector('.dc-xsum');
      if (sum) sum.textContent = TRIPS.includes(x.key) && !num(x.thb) ? t('dc.x.free') : money(num(x.thb) * extraQty(x));
      recalc(form);
    }

    /** Пересчёт на лету: полный прайс, своя цена и скидка, к оплате, залог, сколько взять сейчас */
    function recalc(form) {
      if (!form?.elements.baseTotal || !form.querySelector('[data-dc-full]')) return;
      autoTrips(form);
      const q = (sel) => form.querySelector(sel);
      const cfg = st.pre.discounts || {};
      const base = num(form.elements.baseTotal.value);
      const extra = extrasTotal(readExtras(form));
      const full = base + extra;
      q('[data-dc-full]').textContent = full ? money(full) : '—';
      q('[data-dc-fullparts]').textContent = extra ? t('dc.fullParts', { rent: money(base), extras: money(extra) }) : '';
      const mode = radioVal(form, 'priceMode') || 'full';
      q('[data-dc-custom]').hidden = mode !== 'custom';
      const nDays = Number(q('[data-dc-days]')?.textContent) || 0;
      const note = q('[data-dc-discnote]');
      let pay = full;
      let discount = false;
      note.className = 'dc-discbig';
      note.textContent = '';
      if (mode === 'custom') {
        const raw = String(form.elements.customTotal.value).trim();
        const c = num(raw);
        const warn = (text) => { note.textContent = text; note.className = 'dc-discbig warn'; };
        if (!raw) note.textContent = t('dc.customHint', { full: money(full) });
        else if (!(full > 0)) warn(t('dc.err.no_base_price'));
        else if (c > full) warn(t('dc.err.above_full_price'));
        else if (c < extra) warn(t('dc.err.below_extras'));
        else if (c === full) note.textContent = t('dc.noDiscount');
        else {
          pay = c;
          discount = true;
          const off = full - c;
          const pct = Math.round((off / full) * 1000) / 10;
          // Скидка ничего не держит: агенту больше его порога — одобрят потом; остальным больше порога или «Свои» —
          // владелец и админ увидят в «Вне прайса» (решение владельца 11.12)
          const limit = cfg.approvePct ?? 30;
          const reason = radioVal(form, 'discReason');
          const ownReason = reason === cfg.own || reason === 'Друзья';
          const hint = st.pre.external
            ? (pct > limit ? t('dc.discAgentApproval', { pct: limit }) : '')
            : !cfg.canApprove && pct > limit ? t('dc.discOffPrice', { pct: limit })
              : !cfg.canApprove && ownReason ? t('dc.discOffPriceOwn') : '';
          note.innerHTML = `${esc(t('dc.discBig', { off: money(off), pct, full: money(full), pay: money(c) }))}${hint ? `<br><span class="dc-offhint">💸 ${esc(hint)}</span>` : ''}`;
          note.className = 'dc-discbig is-on';
        }
      }
      q('[data-dc-why]').hidden = !discount;
      const own = radioVal(form, 'discReason') === (cfg.other || 'Другое');
      q('[data-dc-commentlbl]').textContent = own ? `${t('dc.discCommentOwn')} *` : t('dc.discComment');
      const rent = Math.max(0, pay - extra);
      q('[data-dc-paytotal]').textContent = pay || discount ? t('dc.payTotalLine', { total: money(pay), rent: money(rent), perDay: nDays ? money(Math.round(rent / nDays)) : '—', extras: extra ? t('dc.payTotalExtras', { sum: money(extra) }) : '' }) : '';
      // Залог переводом — на чей счёт
      q('[data-dc-depto]').hidden = form.elements.depositMethod.value !== 'transfer';
      // Сколько взять сейчас: к оплате − предоплата брони + залог в батах (залог в другой валюте — отдельно)
      const depCur = form.elements.depositCur.value || 'THB';
      const dep = num(form.elements.deposit.value);
      const thbDep = depCur === 'THB' ? dep : 0;
      const due = Math.max(0, pay - (Number(st.form.prepaid) || 0)) + thbDep;
      const paid = form.elements.paid;
      if (paid.dataset.auto && canEdit()) paid.value = due ? String(due) : '';
      const foreign = dep && depCur !== 'THB' ? ` + ${depText(dep, depCur)}` : '';
      q('[data-dc-paidhint]').textContent = due || foreign ? t('dc.dueNow', { sum: money(due), foreign }) : '';
    }

    /** Цена брони по прошлому прайсу — строкой в карточке договора */
    function agreedBanner(c) {
      const a = c.data?.priceFrom;
      return a?.src === 'booking' && a.now && a.now !== a.base ? `<div class="dc-banner dc-banner--ok">${esc(agreedNote(a))}</div>` : '';
    }

    /**
     * Скидка договора: агента — ждёт одобрения / отклонена; дана — строка со скидкой и «Вне прайса»:
     * владельцу и админу — «✅ Ок» и «💰 Взять доплату»; остальным — что решили
     */
    function discountBanner(c) {
      const d = c.discountFull;
      const rej = c.data.discountRejected;
      const boss = st.pre.discounts?.canApprove;
      if (d?.status === 'pending') {
        return `<div class="dc-banner dc-banner--wait">${esc(t('dc.discPendingAgent', { pct: d.percent, by: d.by || '' }))}
          <div class="muted jr-small">${esc(d.reason)}${d.comment ? ` — «${esc(d.comment)}»` : ''}</div>
          ${boss ? `<div class="dc-actions"><button type="button" class="btn btn--small btn--primary" data-dc-decide="${d.id}:1">✅ ${esc(t('dc.discApprove'))}</button>
            <button type="button" class="btn btn--small" data-dc-decide="${d.id}:0">❌ ${esc(t('dc.discReject'))}</button></div>` : ''}</div>`;
      }
      if (!d && rej) return `<div class="dc-banner dc-banner--bad">${esc(t('dc.discRejected', { by: rej.by || '' }))}</div>`;
      if (d?.status !== 'approved') return '';
      const line = esc(t('dc.discApproved', { pct: d.percent, off: money(d.off), reason: d.reason, by: d.decidedBy ? ` · ${d.decidedBy}` : '' }));
      const by = d.by ? `<div class="muted jr-small">${esc(t('dc.discGivenBy', { by: d.by }))}${d.comment ? ` · «${esc(d.comment)}»` : ''}</div>` : '';
      return `<div class="dc-banner dc-banner--ok">${line}${by}${offPriceBlock(d, boss)}</div>`;
    }

    /** «💸 Вне прайса» в карточке договора */
    function offPriceBlock(d, boss) {
      const note = d.reviewNote ? ` · «${esc(d.reviewNote)}»` : '';
      if (d.review === 'ok') return `<div class="dc-offprice dc-offprice--done">✅ ${esc(t('dc.offPriceOk', { by: d.reviewBy || '', at: ctx.dateTime(d.reviewAt) }))}${note}</div>`;
      if (d.review === 'charge') {
        const ch = d.charge || {};
        return ch.doneAt
          ? `<div class="dc-offprice dc-offprice--done">✅ ${esc(t('dc.chargeDone', { sum: money(ch.paid), at: ctx.dateTime(ch.doneAt), by: ch.by || '' }))}</div>`
          : `<div class="dc-offprice">💰 ${esc(t('dc.chargeWait', { sum: money(ch.thb), by: d.reviewBy || '' }))}${note}${ch.task ? ` <span class="muted jr-small">T-${esc(ch.task)}</span>` : ''}</div>`;
      }
      if (d.review !== 'open') return '';
      if (!boss) return `<div class="dc-offprice muted jr-small">💸 ${esc(t('dc.offPriceWait'))}</div>`;
      return `<div class="dc-offprice"><b>💸 ${esc(t('dc.offPrice'))}</b> <span class="muted jr-small">${esc(t('dc.offPriceLead'))}</span>
        <div class="dc-offprice__btns"><button type="button" class="btn btn--small btn--primary" data-dc-review="${d.id}">✅ ${esc(t('dc.offPriceOkBtn'))}</button>
        <details class="dc-charge"><summary class="btn btn--small">💰 ${esc(t('dc.chargeBtn'))}</summary>
          <div class="dc-charge__form" data-dc-chargeform="${d.id}">
            <label class="field"><span>${esc(t('dc.chargeSum'))}</span><input class="search" name="chargeThb" inputmode="numeric" autocomplete="off" data-nodraft></label>
            <label class="field"><span>${esc(t('dc.chargeNote'))}</span><input class="search" name="chargeNote" maxlength="300" autocomplete="off" data-nodraft></label>
            <p class="muted jr-small">${esc(t('dc.chargeHint', { by: d.by || '' }))}</p>
            <button type="button" class="btn btn--small btn--primary" data-dc-charge="${d.id}">💰 ${esc(t('dc.chargeSend'))}</button>
          </div></details></div></div>`;
    }

    /* ------------------------------------------ Клиент из базы */

    const plateDigits = (p) => String(p || '').replace(/\D/g, '');

    /** Выбрали клиента в поиске: его данные (и последнего договора) — в форму; бронь — техника и даты */
    async function applyClient(c) {
      const form = document.querySelector('[data-dc-form]');
      if (!form) return;
      const set = (name, value) => {
        const el = form.elements[name];
        if (!el) return;
        el.value = value ?? '';
        el.classList.remove('dc-ai-unsure');
        el.classList.toggle('dc-ai-filled', Boolean(value));
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      // Все поля клиента — заново: данные прежнего клиента не остаются
      set('r_name', c.name);
      set('r_phone', c.phone);
      set('r_passport', c.passport);
      set('r_nationality', c.nationality);
      set('r_license', c.license);
      set('r_address', c.address);
      // Бронь клиента: техника и даты (если технику ещё не выбрали)
      const b = c.booking;
      const v = b?.plates?.length ? st.pre.vehicles.find((x) => plateDigits(x.plate) === plateDigits(b.plates[0])) : null;
      if (v && (!form.elements.vehicleId.value || form.elements.vehicleId.value === String(v.id))) {
        const time = (x) => (form.elements[x].value.split('T')[1] || '12:00');
        if (b.from) set('from', `${b.from.slice(0, 10)}T${time('from')}`);
        if (b.to) set('to', `${b.to.slice(0, 10)}T${time('to')}`);
        rebuildVehicles(form);
        set('vehicleId', String(v.id));
        await refreshQuote(form, true);
      }
      const cur = readContract(form);
      st.form = { ...st.form, ...cur.data, lang: cur.lang };
    }
    if (ctx.pick) ctx.pick.on('dc-client', (c) => { applyClient(c); });

    /* ------------------------------------------ ИИ: заполнить договор по фото */

    // Фото держим в браузере: документы клиента никуда не сохраняются, фото техники
    // после сохранения договора уходят в «Фото при выдаче»
    function resetAi() {
      st.ai = { files: [], busy: false, result: null, error: null };
    }
    const AI_INPUT = {
      name: 'r_name', passport: 'r_passport', nationality: 'r_nationality', license: 'r_license', licenseCategories: 'r_license', licenseValidTo: 'r_license',
      phone: 'r_phone', plate: 'plate', model: 'model', color: 'color', mileage: 'mileage', fuel: 'fuel', from: 'from', to: 'to'
    };
    const SOURCE = { fleet: 'dc.ai.src.fleet', crm: 'dc.ai.src.crm', request: 'dc.ai.src.request', photo: 'dc.ai.src.photo' };

    function aiBlock() {
      const a = st.ai || { files: [] };
      const thumbs = a.files.map((f, i) => `<figure class="dc-thumb"><img src="${esc(f.url)}" alt="">
        ${a.busy ? '' : `<button type="button" class="icon-btn" data-dc-aidel="${i}" aria-label="${esc(t('dc.delete'))}">✕</button>`}</figure>`).join('');
      const r = a.result;
      let out = '';
      if (a.busy) out = `<p class="dc-ai-busy">⏳ ${esc(t('dc.ai.busy'))}</p>`;
      else if (a.error) out = `<p class="md-status is-error" role="status">${esc(a.error)}</p>`;
      else if (r) {
        const lines = [];
        lines.push(r.vehicle ? `🚗 ${esc(t('dc.ai.vehicle', { v: `${r.vehicle.model} · ${r.vehicle.plate}` }))}` : `🚗 ${esc(t('dc.ai.vehicleNone'))}`);
        if (r.client) lines.push(`👤 ${esc(t('dc.ai.client', { name: r.client.name }))}`);
        if (r.booking) lines.push(`📅 ${esc(t('dc.ai.booking', { from: dmy(r.booking.from), to: dmy(r.booking.to), src: t(SOURCE[r.booking.source] || 'dc.ai.src.photo') }))}`);
        out = `<p class="md-status is-ok" role="status">✓ ${esc(t('dc.ai.done', { n: r.filledCount }))}${r.unsureCount ? ` ${esc(t('dc.ai.check'))}` : ''}</p>
          <ul class="dc-ai-lines">${lines.map((l) => `<li>${l}</li>`).join('')}</ul>
          ${r.warnings.length ? `<ul class="dc-ai-warn">${r.warnings.map((w) => `<li>⚠️ ${esc(w)}</li>`).join('')}</ul>` : ''}
          <p class="muted jr-small">${esc(t('dc.ai.cost', { model: r.modelName, usd: r.usd }))}</p>`;
      }
      return `<section class="card dc-sec dc-ai" data-dc-ai>
        <h3>🤖 ${esc(t('dc.ai.title'))}</h3>
        <p class="muted jr-small">${esc(t('dc.ai.hint'))}</p>
        ${thumbs ? `<div class="dc-thumbs">${thumbs}</div>` : ''}
        <div class="dc-actions">
          <label class="btn btn--small${a.busy ? ' is-disabled' : ''}"><span>📷 ${esc(t('op.camera'))}</span><input type="file" accept="image/*" capture="environment" data-dc-aifiles hidden${a.busy ? ' disabled' : ''}></label>
          <label class="btn btn--small${a.busy ? ' is-disabled' : ''}"><span>🖼 ${esc(t('dc.ai.add'))}</span><input type="file" accept="image/*" multiple data-dc-aifiles hidden${a.busy ? ' disabled' : ''}></label>
          <button type="button" class="btn btn--primary btn--small" data-dc-airun${a.files.length && !a.busy ? '' : ' disabled'}>🤖 ${esc(t('dc.ai.run'))}</button>
          <span class="muted jr-small">${a.files.length}/8</span>
        </div>
        ${out}
        <p class="muted jr-small">🔒 ${esc(t('dc.ai.private'))}</p>
      </section>`;
    }

    /** Обновить только блок ИИ — форма (и то, что в неё уже вписали) не трогается */
    function refreshAi() {
      const box = document.querySelector('[data-dc-ai]');
      if (box) box.outerHTML = aiBlock();
      else ctx.rerender();
    }

    const toDataUrl = (blob) => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    const toBase64 = (blob) => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]+,/, ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });

    async function addAiFiles(files) {
      for (const file of files) {
        if (st.ai.files.length >= 20) break;
        try {
          const blob = await ctx.prepareShot(file);
          // Превью — data:-ссылкой: blob: сайт сотрудников не показывает (Content-Security-Policy)
          st.ai.files.push({ blob, url: await toDataUrl(blob) });
        } catch { /* не фото */ }
      }
      st.ai.error = null;
      refreshAi();
    }

    async function runAi() {
      const form = document.querySelector('[data-dc-form]');
      if (!form || !st.ai.files.length || st.ai.busy) return;
      st.ai.busy = true;
      st.ai.error = null;
      st.ai.result = null;
      refreshAi();
      try {
        const photos = await Promise.all(st.ai.files.map(async (f) => {
          const blob = f.blob || await (await fetch(f.url, { credentials: 'same-origin' })).blob();
          return { type: blob.type || 'image/jpeg', data: await toBase64(blob) };
        }));
        const r = await api('/docs/recognize', { body: { photos, lang: uiLang() } });
        st.ai.busy = false;
        const current = document.querySelector('[data-dc-form]');
        st.ai.result = await applyAi(current || form, r);
      } catch (err) {
        st.ai.busy = false;
        st.ai.error = errText(err);
      }
      refreshAi();
    }

    /** Ответ ИИ → поля формы: вписанное ИИ — голубое, в чём он не уверен — жёлтое */
    async function applyAi(form, r) {
      const unsure = new Set((r.unsure || []).map((k) => AI_INPUT[k]).filter(Boolean));
      const filled = new Set();
      for (const el of form.querySelectorAll('.dc-ai-filled, .dc-ai-unsure')) el.classList.remove('dc-ai-filled', 'dc-ai-unsure');
      const set = (name, value) => {
        const el = form.elements[name];
        if (!el || value === '' || value === null || value === undefined) return;
        el.value = value;
        filled.add(name);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const f = r.fields || {};
      set('r_name', f.name);
      set('r_passport', f.passport);
      set('r_nationality', f.nationality);
      set('r_license', f.license);
      set('r_phone', f.phone);
      set('r_address', f.address);
      if (r.booking?.from) set('from', `${r.booking.from}T${(form.elements.from.value || 'T12:00').split('T')[1] || '12:00'}`);
      if (r.booking?.to) set('to', `${r.booking.to}T${(form.elements.to.value || 'T12:00').split('T')[1] || '12:00'}`);
      if (r.request && form.elements.requestId && [...form.elements.requestId.options].some((o) => o.value === String(r.request.id))) {
        form.elements.requestId.value = String(r.request.id);
        st.form.requestId = r.request.id;
      }
      if (r.vehicle && vehicleById(r.vehicle.id)) {
        set('vehicleId', String(r.vehicle.id));
        await refreshQuote(form, true);
        for (const n of ['model', 'plate', 'color']) if (form.elements[n]?.value) filled.add(n);
        // Цвета нет в «Парке» — берём с фото
        if (!form.elements.color?.value) set('color', f.color);
      } else {
        set('plate', f.plate);
        set('model', f.model);
        set('color', f.color);
        if (r.booking) await refreshQuote(form, false);
      }
      set('mileage', f.mileage);
      if (f.fuel !== null && f.fuel !== undefined) set('fuel', String(f.fuel));
      for (const name of filled) form.elements[name]?.classList.add('dc-ai-filled');
      for (const name of unsure) if (filled.has(name)) form.elements[name]?.classList.add('dc-ai-unsure');
      // Если форму перерисуют — значения не потеряются
      const cur = readContract(form);
      st.form = { ...st.form, ...cur.data, lang: cur.lang };
      const modelName = r.model === 'claude-opus-5-5' ? 'Claude Opus 5.5' : r.model === 'claude-sonnet-5-6' ? 'Claude Sonnet 5.6' : r.model === 'claude-haiku-5-5' ? 'Claude Haiku 5.5' : r.model;
      return {
        ...r, warnings: r.warnings || [], filledCount: filled.size, unsureCount: [...unsure].filter((n) => filled.has(n)).length,
        modelName, usd: (r.usd || 0).toFixed(2)
      };
    }

    /** После сохранения нового договора: фото техники с ИИ-подписями — в «Фото при выдаче» */
    async function attachAiPhotos(contractId) {
      const r = st.ai?.result;
      const list = r ? (r.photos || []).filter((p) => p.caption && st.ai.files[p.index]).slice(0, 20) : [];
      let n = 0;
      const fromDraft = [];
      // Фото документов (свои, не из «＋ Операция») — только в отчёт о выдаче в WhatsApp, потом удаляются
      for (const p of (r?.photos || []).filter((x) => ['passport', 'licence', 'id_card', 'booking'].includes(x.kind))) {
        const f = st.ai.files[p.index];
        if (f?.blob) await ctx.uploadImage(`/docs/pending-photo?contract=${contractId}`, f.blob).catch(() => null);
      }
      for (const p of list) {
        const f = st.ai.files[p.index];
        if (f.draftIndex !== undefined) { fromDraft.push({ index: f.draftIndex, caption: p.caption }); continue; }
        try {
          await ctx.uploadImage(`/docs/photo?contract=${contractId}&caption=${encodeURIComponent(p.caption)}`, f.blob);
          n++;
        } catch { /* остальные фото добавят вручную */ }
      }
      // Договор из «＋ Операция»: фото техники переходят из черновика, черновик закрывается
      if (st.ai?.draftId) {
        try { n += (await api('/op/draft/attach', { body: { id: st.ai.draftId, contractId, photos: fromDraft } })).photos || 0; } catch { /* черновик удалится сам через неделю */ }
      }
      return n;
    }

    /** Из «＋ Операция» (выдача): новый договор — фото черновика и то, что ИИ уже прочитал */
    async function openNewFromDraft(draft) {
      if (!st.pre) {
        try { st.pre = await api('/docs/prefill'); } catch { /* форма без подсказок */ }
      }
      // Выдача из «＋ Операция»: техника и клиент, выбранные в шаге «С кем»
      const f = draft.form || {};
      const renter = f.clientName ? {
        name: f.clientName, phone: f.clientPhone || '', passport: f.clientPassport || '', nationality: f.clientNationality || '',
        license: f.clientLicense || '', address: f.clientAddress || ''
      } : undefined;
      openNew({ vehicleId: f.vehicleId || undefined, renter });
      st.ai = {
        files: (draft.photos || []).map((p) => ({ url: `/api/staff/op/draft/photo?id=${draft.id}&i=${p.i}&k=${p.key}`, draftIndex: p.i })),
        busy: false, result: null, error: null, draftId: draft.id
      };
      ctx.rerender();
      const r = draft.proposal?.contract ? { ...draft.proposal.contract, model: draft.proposal.model, usd: draft.proposal.usd || 0 } : null;
      if (!r) return;
      for (let i = 0; i < 40 && !document.querySelector('[data-dc-form]'); i++) await new Promise((ok) => setTimeout(ok, 50));
      const form = document.querySelector('[data-dc-form]');
      if (!form) return;
      st.ai.result = await applyAi(form, r);
      refreshAi();
    }

    /** Кнопки документа: PDF, подписи, ссылка, WhatsApp, удалить */
    function docActions(d) {
      const pdfReady = st.list?.pdfReady;
      const sign = (who) => (d.signed[who]
        ? `<span class="pill pill--free">✍️ ${esc(t(`dc.who.${who}`))} · ${esc(dt(d.signed[who].at))}${d.signed[who].via === 'link' ? ` · ${esc(t('dc.viaLink'))}` : ''}</span>`
        : canEdit() ? `<button type="button" class="btn btn--small" data-dc-sign="${d.id}:${who}">✍️ ${esc(t(`dc.signBy.${who}`))}</button>` : '');
      return `<div class="dc-actions">
        <button type="button" class="btn btn--small" data-dc-pdf="${d.id}"${pdfReady ? '' : ' disabled'}>📄 PDF</button>
        ${d.kind === 'receipt' ? '' : sign('renter')}${sign('company')}
        ${canEdit() && d.kind !== 'receipt' && !d.signed.renter ? `<button type="button" class="btn btn--small" data-dc-link="${d.id}">🔗 ${esc(t('dc.link'))}</button>` : ''}
        ${canEdit() ? `<button type="button" class="btn btn--small" data-dc-send="${d.id}"${pdfReady ? '' : ' disabled'}>💬 ${esc(t('dc.sendWa'))}</button>` : ''}
        ${d.sentAt ? `<span class="muted jr-small">💬 ${esc(t('dc.sentTo', { to: d.sentTo || '', at: ctx.dateTime(d.sentAt) }))}</span>` : ''}
        ${canEdit() ? `<button type="button" class="link jr-small dc-del" data-dc-del="${d.id}">${esc(t('dc.delete'))}</button>` : ''}
      </div>`;
    }

    /* ---------------------------------------------------- Документы к договору */

    function linesText(list) {
      return (list || []).map((x) => `${x.text || ''}${x.thb ? ` — ${x.thb}` : ''}`).join('\n');
    }
    function parseLines(text) {
      return String(text || '').split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
        const m = /^(.*?)[\s;:—–-]*([\d][\d\s,.]*)\s*(฿|thb|бат\S*)?\s*$/i.exec(line);
        return m && m[1].trim() ? { text: m[1].trim(), thb: Number(m[2].replace(/[\s,]/g, '')) || null } : { text: line, thb: null };
      });
    }

    function subForm(kind, doc) {
      const c = st.one.contract.data;
      const d = doc?.data || st.sub?.data || {};
      const id = doc?.id || '';
      if (kind === 'receipt') {
        const it = (type) => d.items?.find((x) => x.type === type);
        const other = d.items?.find((x) => x.type === 'other');
        return `<form class="dc-sub" data-dc-key="receipt-${st.id}-${id || 'new'}" data-dc-sub="receipt" data-id="${id}">
          <div class="dc-grid">
            ${fld(t('dc.date'), inp('date', d.date || new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10), 'type="date"'))}
            ${fld(t('dc.rentPaid'), inp('rent', it('rent')?.thb ?? (doc ? '' : c.total ?? ''), 'inputmode="numeric"'))}
            ${fld(t('dc.depositPaid'), inp('deposit', it('deposit')?.thb ?? (doc ? '' : c.deposit ?? ''), 'inputmode="numeric"'))}
            ${fld(t('dc.otherWhat'), inp('otherText', other?.text || ''))}${fld(t('dc.otherSum'), inp('otherThb', other?.thb ?? '', 'inputmode="numeric"'))}
            ${fld(t('dc.payMethod'), inp('method', d.method ?? (doc ? '' : c.payMethod || ''), `placeholder="${esc(t('dc.payHint'))}"`), 'dc-wide')}
          </div>
          <div class="dc-actions"><button type="submit" class="btn btn--primary btn--small">${esc(t('dc.save'))}</button><button type="button" class="btn btn--small" data-dc-subclose>${esc(t('dc.cancel'))}</button></div>
        </form>`;
      }
      if (kind === 'return') {
        const eq = (st.pre.equipment[typeOf(c.vehicleType)] || []).filter((x) => c.equipment?.some((e) => e.key === x.key && e.ok));
        const idx = (key) => c.equipment.findIndex((e) => e.key === key);
        return `<form class="dc-sub" data-dc-key="return-${st.id}-${id || 'new'}" data-dc-sub="return" data-id="${id}">
          <div class="dc-grid">
            ${fld(t('dc.returnedAt'), inp('at', d.at || new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 16), 'type="datetime-local"'))}
            ${fld(t('dc.mileage'), inp('mileage', d.mileage ?? '', 'inputmode="numeric"'))}${fld(t('dc.fuel'), fuelSelect('fuel', d.fuel ?? c.fuel ?? 4))}
          </div>
          <div class="dc-eq"><span class="muted jr-small">${esc(t('dc.returnedEq'))}</span>${eq.map((x) => `<label class="mk-check"><input type="checkbox" name="req_${idx(x.key)}"${d.equipment?.[idx(x.key)] === false ? '' : ' checked'}> ${esc(label(x))}</label>`).join('')}</div>
          ${fld(t('dc.damages'), `<textarea class="search" name="damages" rows="3" placeholder="${esc(t('dc.linesHint'))}">${esc(linesText(d.damages))}</textarea>`, 'dc-wide')}
          ${fld(t('dc.deductions'), `<textarea class="search" name="deductions" rows="3" placeholder="${esc(t('dc.linesHint'))}">${esc(linesText(d.deductions))}</textarea>`, 'dc-wide')}
          ${fld(t('dc.refundMethod'), inp('refundMethod', d.refundMethod || '', `placeholder="${esc(t('dc.payHint'))}"`))}
          <div class="dc-actions"><button type="submit" class="btn btn--primary btn--small">${esc(t('dc.save'))}</button><button type="button" class="btn btn--small" data-dc-subclose>${esc(t('dc.cancel'))}</button></div>
        </form>`;
      }
      // Дополнение: продление и / или замена техники
      const e = d.extension;
      const s = d.swap;
      return `<form class="dc-sub" data-dc-key="addendum-${st.id}-${id || 'new'}" data-dc-sub="addendum" data-id="${id}">
        ${fld(t('dc.date'), inp('date', d.date || new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10), 'type="date"'))}
        <label class="mk-check"><input type="checkbox" name="ext"${!doc || e ? ' checked' : ''}> <b>${esc(t('dc.extension'))}</b></label>
        <div class="dc-grid">
          ${fld(t('dc.newReturn'), inp('newReturn', e?.newReturn || '', 'type="datetime-local"'))}
          ${fld(t('dc.perDay'), inp('extPerDay', e?.perDay ?? c.perDay ?? '', 'inputmode="numeric"'))}
          ${fld(t('dc.extraPrice'), inp('extraPrice', e?.extraPrice ?? '', 'inputmode="numeric"'))}${fld(t('dc.paid'), inp('extPaid', e?.paid ?? '', 'inputmode="numeric"'))}
        </div>
        <label class="mk-check"><input type="checkbox" name="swapOn"${s ? ' checked' : ''}> <b>${esc(t('dc.swap'))}</b></label>
        <div class="dc-grid">
          ${fld(t('dc.newVehicle'), `<select class="search" name="swapVehicle">${vehicleOptions(s?.vehicleId)}</select>`, 'dc-wide')}
          ${fld(t('dc.oldMileage'), inp('oldMileage', s?.oldMileage ?? '', 'inputmode="numeric"'))}${fld(t('dc.oldFuel'), fuelSelect('oldFuel', s?.oldFuel ?? 4))}
          ${fld(t('dc.newMileage'), inp('newMileage', s?.newMileage ?? '', 'inputmode="numeric"'))}${fld(t('dc.newFuel'), fuelSelect('newFuel', s?.newFuel ?? 8))}
          ${fld(t('dc.reason'), inp('reason', s?.reason || ''), 'dc-wide')}
        </div>
        <div class="dc-actions"><button type="submit" class="btn btn--primary btn--small">${esc(t('dc.save'))}</button><button type="button" class="btn btn--small" data-dc-subclose>${esc(t('dc.cancel'))}</button></div>
      </form>`;
    }

    function photosBlock() {
      const doc = st.one.children.find((x) => x.kind === 'photos');
      const count = doc?.photos || 0;
      const thumbs = doc ? Array.from({ length: count }, (_, i) => `<figure class="dc-thumb"><img src="/api/staff/docs/photo?id=${doc.id}&i=${i}" alt="">
        ${canEdit() ? `<button type="button" class="icon-btn" data-dc-photodel="${doc.id}:${i}" aria-label="${esc(t('dc.delete'))}">✕</button>` : ''}</figure>`).join('') : '';
      return `<section class="card dc-sec"><h3>📷 ${esc(t('dc.kind.photos'))} <span class="muted jr-small">${count}/20</span></h3>
        ${canEdit() && count < 20 ? `<div class="dc-row">
          ${fld(t('dc.photoWhat'), `<select class="search" data-dc-caption>${st.pre.photoCaptions.map((p) => `<option value="${p.key}"${p.key === st.photoCaption ? ' selected' : ''}>${esc(label(p))}</option>`).join('')}</select>`)}
          <label class="btn btn--small"><span>📷 ${esc(t('dc.addPhoto'))}</span><input type="file" accept="image/*" multiple data-dc-photos hidden></label>
        </div>` : ''}
        ${thumbs ? `<div class="dc-thumbs">${thumbs}</div>` : `<p class="muted jr-small">${esc(t('dc.photosHint'))}</p>`}
        ${doc && count ? docActions(doc) : ''}
      </section>`;
    }

    function subBlock(kind) {
      const docs = st.one.children.filter((x) => x.kind === kind);
      const open = st.sub && st.sub.kind === kind;
      // Акт возврата — один на договор
      const canAdd = canEdit() && !(kind === 'return' && docs.length);
      const rows = docs.map((d) => `<div class="dc-doc">
        <div class="dc-doc__head"><b>${esc(d.number)}</b> <span class="muted jr-small">${esc(ctx.dateTime(d.createdAt))} · ${esc(d.by || '')}</span>
          ${canEdit() ? `<button type="button" class="link jr-small" data-dc-subedit="${d.id}">${esc(t('dc.edit'))}</button>` : ''}</div>
        ${open && st.sub.id === d.id ? subForm(kind, st.sub.doc) : docActions(d)}
      </div>`).join('');
      return `<section class="card dc-sec"><h3>${KIND_ICON[kind]} ${esc(t(`dc.kind.${kind}`))}</h3>
        ${rows}
        ${open && !st.sub.id ? subForm(kind, null) : canAdd ? `<button type="button" class="btn btn--small" data-dc-subnew="${kind}">＋ ${esc(t(`dc.add.${kind}`))}</button>` : ''}
      </section>`;
    }

    function renderEditor() {
      if (!st.form) return `<div class="dc"><p class="muted">${esc(t('app.loading'))}</p></div>`;
      const c = st.one?.contract;
      return `<div class="dc">
        <div class="dc-toolbar">
          <button type="button" class="btn btn--small" data-dc-back>← ${esc(t('dc.back'))}</button>
          <h2 class="dc-title">${c ? `${esc(c.number)}` : esc(t('dc.newContract'))}</h2>
        </div>
        ${st.msg ? `<p class="md-status is-${st.msg.kind}" role="status">${esc(st.msg.text)}</p>` : ''}
        ${c ? `<section class="card dc-sec"><h3>📄 ${esc(t('dc.kind.contract'))}</h3>${groupBanner(c)}${agreedBanner(c)}${discountBanner(c)}${docActions(c)}${issueBlock(c)}</section>` : ''}
        ${!c && canEdit() ? aiBlock() : ''}
        ${contractForm()}
        ${c ? `${photosBlock()}${subBlock('receipt')}${subBlock('return')}${subBlock('addendum')}` : ''}
      </div>`;
    }

    function render() {
      if (st.failed) return `<div class="dc"><div class="card empty">${esc(t('app.loadFailed'))}</div></div>`;
      if (!st.list || !st.pre) return `<div class="dc"><div class="card empty">${esc(t('app.loading'))}</div></div>`;
      // Доп. услуги — из скрытого поля (его же восстанавливает черновик формы), потом пересчёт денег
      if (st.view === 'edit') setTimeout(() => { const form = document.querySelector('[data-dc-form]'); if (form) { drawExtras(form); recalc(form); } }, 0);
      if (st.view === 'edit' && st.pendingQuote) {
        st.pendingQuote = false;
        setTimeout(() => { const form = document.querySelector('[data-dc-form]'); if (form) refreshQuote(form, true); }, 0);
      }
      if (st.view === 'edit' && st.pendingRequest) {
        const id = st.pendingRequest;
        st.pendingRequest = null;
        setTimeout(() => {
          const form = document.querySelector('[data-dc-form]');
          if (!form) return;
          if (form.elements.requestId && [...form.elements.requestId.options].some((o) => o.value === String(id))) form.elements.requestId.value = String(id);
          fillFromRequest(form, id);
        }, 0);
      }
      if (st.view === 'group') return renderGroup();
      return st.view === 'edit' ? renderEditor() : renderList();
    }

    /** Выдача по договору: статус техники «В аренде» (или «Бронь») — с подтверждением и отменой */
    function issueBlock(c) {
      const d = c.data;
      if (c.issued) {
        const i = c.issued;
        return `<div class="dc-issued">🔑 ${esc(t(i.kind === 'reserve' ? 'dc.issuedReserve' : 'dc.issuedRent', { from: dmy(i.from), to: dmy(i.to), at: ctx.dateTime(i.at), by: i.by || '' }))}
          ${canEdit() ? `<button type="button" class="link jr-small dc-del" data-dc-unissue="${c.id}">${esc(t('dc.unissue'))}</button>` : ''}</div>`;
      }
      // Договор из отчёта группы: техника выдана (или возвращена) по отчёту — «Выдать» не нужно
      if (c.group?.closedAt) return `<div class="dc-issued">↩️ ${esc(t('dc.grp.closedAt', { at: ctx.dateTime(c.group.closedAt) }))}</div>`;
      if (c.group?.issuedAt) return `<div class="dc-issued">📥 ${esc(t('dc.grp.issuedAt', { at: ctx.dateTime(c.group.issuedAt) }))}</div>`;
      if (!canEdit()) return '';
      if (!d.vehicleId || !d.to) return `<p class="muted jr-small">${esc(t('dc.issueNeed'))}</p>`;
      const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
      const reserve = d.from && d.from.slice(0, 10) > today;
      // Бронь из отчёта группы уже стоит: вторую не ставим, выдать — в день выдачи
      if (reserve && c.group) return `<p class="muted jr-small">📥 ${esc(t('dc.grp.bookedInGroup'))}</p>`;
      return `<button type="button" class="btn btn--small btn--primary" data-dc-issue="${c.id}">🔑 ${esc(t(reserve ? 'dc.issueReserve' : 'dc.issueRent'))}</button>`;
    }

    /* ------------------------------------------------- Договор по брони */

    const bookingLine = (b) => [b.clientName || '—', `${dmy(b.from)}–${dmy(b.to)}`, b.total ? t('dc.bkTotal', { sum: money(b.total) }) : '', t('dc.bkPrepaid', { sum: money(b.prepaid || 0) })].filter(Boolean).join(' · ');

    /** Бронь техники из «＋ Операция»: учесть (клиент, даты, сумма, предоплата) или нет */
    function bookingBox(f) {
      if (f.bookingOpId) {
        const b = st.bookings.find((x) => x.opId === Number(f.bookingOpId));
        // Бронь-комбо: эта машина — только на свой кусок, дальше замена (курьер привезёт следующую)
        const dm = (iso) => `${String(iso).slice(8, 10)}.${String(iso).slice(5, 7)}`;
        const combo = b?.combo ? `<br><small>🔀 ${esc(t('dc.bkCombo', { parts: b.combo.map((x) => `${dm(x.from)}–${dm(x.to)} ${x.model || ''} · ${x.plate}`).join(' → ') }))}</small>` : '';
        return `<p class="dc-booking dc-booking--on">🔖 ${esc(t('dc.bkUsed'))}${b ? `: ${esc(bookingLine(b))}` : ''}
          ${!st.id && canEdit() ? ` <button type="button" class="link jr-small" data-dc-nobooking>${esc(t('dc.bkDrop'))}</button>` : ''}${combo}</p>`;
      }
      if (st.id || !canEdit() || !st.bookings.length) return '';
      return st.bookings.map((b) => `<p class="dc-booking">🔖 ${esc(t('dc.bkFound'))}: ${esc(bookingLine(b))}
        <button type="button" class="btn btn--small" data-dc-usebooking="${b.opId}">${esc(t('dc.bkUse'))}</button></p>`).join('');
    }
    function showBooking(form) {
      const box = form.querySelector('[data-dc-booking]');
      if (box) box.innerHTML = bookingBox(st.form);
      const pre = form.querySelector('[data-dc-prepaid]');
      if (pre) {
        pre.hidden = !st.form.prepaid;
        pre.textContent = st.form.prepaid ? t('dc.prepaidLine', { sum: money(st.form.prepaid) }) : '';
      }
    }
    /** Брони выбранной техники; из «Парка» с датами брони — учитываем сразу */
    async function loadBookings(form) {
      if (st.id) return;
      const vid = form.elements.vehicleId.value;
      st.bookings = [];
      if (vid) {
        try { st.bookings = (await api(`/ops/bookings?vehicleId=${vid}`)).items || []; } catch { st.bookings = []; }
      }
      const auto = st.bookings.find((b) => b.opId === Number(st.form.bookingOpId))
        || (st.form.autoBooking ? st.bookings.find((b) => b.from === String(form.elements.from.value).slice(0, 10)) : null);
      st.form.autoBooking = false;
      if (st.form.bookingOpId && !st.bookings.some((b) => b.opId === Number(st.form.bookingOpId))) dropBooking(form);
      if (auto) applyBooking(form, auto);
      else showBooking(form);
    }
    function applyBooking(form, b) {
      const timeOf = (v) => (String(v || '').includes('T') ? String(v).split('T')[1] : '12:00');
      form.elements.bookingOpId.value = b.opId;
      st.form.bookingOpId = b.opId;
      st.form.prepaid = b.prepaid || 0;
      form.elements.from.value = `${b.from}T${timeOf(form.elements.from.value)}`;
      form.elements.to.value = `${b.to}T${timeOf(form.elements.to.value)}`;
      if (!form.elements.r_name.value && b.clientName) form.elements.r_name.value = b.clientName;
      if (!form.elements.r_phone.value && b.clientPhone) form.elements.r_phone.value = b.clientPhone;
      // Паспорт и права, внесённые при брони
      for (const [el, v] of [['r_passport', b.clientPassport], ['r_nationality', b.clientNationality], ['r_license', b.clientLicense], ['r_address', b.clientAddress]]) {
        if (v && form.elements[el] && !form.elements[el].value) form.elements[el].value = v;
      }
      // Что ещё внесли в бронь: время выдачи, место доставки, цена за сутки, залог в батах
      const x = b.extras || {};
      if (x.time) form.elements.from.value = `${b.from}T${x.time}`;
      if (x.address && form.elements.pickupPlace && !form.elements.pickupPlace.value) form.elements.pickupPlace.value = x.address.slice(0, 80);
      // Залог из брони — в её валюте (баты, доллары, рубли, евро)
      if (x.deposit && form.elements.deposit) {
        form.elements.deposit.value = x.deposit;
        form.elements.depositCur.value = DEP_CURS.includes(x.depositCur) ? x.depositCur : 'THB';
      }
      if (x.clientPay && form.elements.payMethod && !form.elements.payMethod.value) form.elements.payMethod.value = t(`op.cpay.${x.clientPay}`);
      const out = form.querySelector('[data-dc-days]');
      if (out) out.textContent = days(form.elements.from.value, form.elements.to.value);
      // Доставка и забор из брони — строками доп. услуг с её ценой и временем (можно поменять)
      const trips = readExtras(form).filter((e) => !TRIPS.includes(e.key));
      if (x.handover === 'delivery') trips.push({ key: 'delivery', thb: String(x.deliveryFee || 0), qty: 1, time: x.time || '', timeSet: true });
      if (x.returnPickup) trips.push({ key: 'pickup', thb: String(x.returnFee || 0), qty: 1, time: x.returnTime || '', timeSet: true });
      // Шлемы с ценой из брони (500 / 800 / своя за всю аренду; «Бесплатно» — 0 ฿) — строкой доп. услуг
      const helmetKeys = ['helmet500', 'helmet800', 'helmet'];
      if (x.helmets && (x.helmetFree || x.helmetFee)) {
        const key = x.helmetFree ? 'helmet' : x.helmetFee === 500 ? 'helmet500' : x.helmetFee === 800 ? 'helmet800' : 'helmet';
        trips.splice(0, trips.length, ...trips.filter((e) => !helmetKeys.includes(e.key)));
        trips.push({ key, thb: String(x.helmetFree ? 0 : x.helmetFee), qty: x.helmets });
      }
      writeExtras(form, trips);
      drawExtras(form);
      // Сумма брони ниже прайса — «своя цена» (скидка, нужна причина); иначе это и есть аренда.
      // Прайс — на день брони (снимок при брони): поменяли цены позже — клиенту цена брони, без скидки
      if (b.total) {
        const now = num(form.elements.baseTotal.value);
        const base = num(b.listTotal) || now;
        const nDays = Number(days(form.elements.from.value, form.elements.to.value)) || 0;
        // День брони — по времени Таиланда (снимок записан в UTC)
        const at = Date.parse(b.priceAt || b.at || '');
        st.agreed = b.listTotal && nDays ? { src: 'booking', vehicleId: form.elements.vehicleId.value || b.vehicleId || null, days: nDays, base,
          at: Number.isFinite(at) ? new Date(at + 7 * 3600000).toISOString().slice(0, 10) : null, now: null } : null;
        if (st.agreed) {
          form.elements.baseTotal.value = base;
          const note = form.querySelector('[data-dc-quote]');
          st.quoteNote = agreedNote(st.agreed) || st.quoteNote;
          if (note && st.quoteNote) note.textContent = st.quoteNote;
        }
        if (base && b.total < base) {
          setRadio(form, 'priceMode', 'custom');
          form.elements.customTotal.value = b.total + extrasTotal(trips);
        } else {
          form.elements.baseTotal.value = b.total;
          setRadio(form, 'priceMode', 'full');
        }
      }
      form.elements.paid.value = '';
      form.elements.paid.dataset.auto = '1';
      showBooking(form);
      rebuildVehicles(form);
      // Шлемы и детское кресло — галочкой в «Комплектации» (после выбора техники список уже нужного типа)
      if (x.helmets && form.elements.eq_helmets) {
        form.elements.eq_helmets.checked = true;
        if (form.elements.helmets) form.elements.helmets.value = x.helmets;
      }
      if (x.childSeat && form.elements.eq_child_seat) form.elements.eq_child_seat.checked = true;
      recalc(form);
      // Цена брони по прайсу на день брони: узнать текущий на эти даты — для строки «прайс до изменения» (цену брони это не меняет)
      if (st.agreed) refreshQuote(form, false);
    }
    function dropBooking(form) {
      if (st.agreed?.src === 'booking') st.agreed = null;
      form.elements.bookingOpId.value = '';
      st.form.bookingOpId = null;
      st.form.prepaid = null;
      showBooking(form);
      rebuildVehicles(form);
    }

    /* ------------------------------------------------------------ Форма */

    function readContract(form) {
      const g = (n) => form.elements[n]?.value ?? '';
      const v = vehicleById(g('vehicleId'));
      const type = typeOf(v?.type || st.form.vehicleType);
      return {
        lang: g('lang') || 'en',
        data: {
          vehicleId: g('vehicleId') || null, vehicleType: v?.type || st.form.vehicleType || null,
          model: g('model'), plate: g('plate'), color: g('color'), vin: g('vin'),
          from: g('from'), to: g('to'), pickupPlace: g('pickupPlace'), returnPlace: g('returnPlace'),
          renter: { name: g('r_name'), passport: g('r_passport'), nationality: g('r_nationality'), license: g('r_license'), phone: g('r_phone'), address: g('r_address') },
          mileage: g('mileage'), fuel: g('fuel'),
          equipment: (st.pre.equipment[type] || []).map((it) => ({ key: it.key, ok: Boolean(form.elements[`eq_${it.key}`]?.checked), ...(it.key === 'helmets' ? { count: g('helmets') } : {}) })),
          // Аренду, цену за сутки и скидку считает сервер — из прайса, доп. услуг и своей цены
          baseTotal: g('baseTotal'), extras: readExtras(form).map(({ key, text, thb, qty, time }) => ({ key, text, thb, qty, time })),
          priceMode: radioVal(form, 'priceMode') || 'full', customTotal: g('customTotal'),
          discount: radioVal(form, 'priceMode') === 'custom' ? { reason: radioVal(form, 'discReason'), comment: g('discComment') } : null,
          deposit: g('deposit'), depositCur: g('depositCur'), depositMethod: g('depositMethod'), depositTo: g('depositTo'),
          paid: g('paid'), paidAuto: Boolean(form.elements.paid?.dataset.auto), payMethod: g('payMethod'), cashBy: g('cashBy') || null, courierId: g('courierId') || null,
          requestId: g('requestId') || st.form.requestId || null,
          bookingOpId: g('bookingOpId') || null,
          priceFrom: agreedHolds(form) && num(g('baseTotal')) === st.agreed.base ? st.agreed : null
        }
      };
    }

    /** Техника и даты поменялись — подставляем данные машины и цену из «Прайса» */
    async function refreshQuote(form, vehicleChanged) {
      const v = vehicleById(form.elements.vehicleId.value);
      if (vehicleChanged && v) {
        for (const [n, val] of [['model', v.model], ['plate', v.plate], ['color', v.color], ['vin', v.vin], ['mileage', v.mileage ?? '']]) form.elements[n].value = val ?? '';
        st.form.vehicleType = v.type;
        showVehicleSummary(form);
        const box = form.querySelector('[data-dc-eq]');
        if (box) box.innerHTML = equipmentHtml(typeOf(v.type), null);
        // Шлемы — только у байков: кнопки доп. услуг под тип техники
        const xb = form.querySelector('[data-dc-xbtns]');
        if (xb) xb.innerHTML = extraButtons(typeOf(v.type));
      }
      if (vehicleChanged && !v) showVehicleSummary(form);
      const from = form.elements.from.value;
      const to = form.elements.to.value;
      const out = form.querySelector('[data-dc-days]');
      if (out) out.textContent = days(from, to);
      const note = form.querySelector('[data-dc-quote]');
      if (!v || !from || !to || to.slice(0, 10) < from.slice(0, 10)) { if (vehicleChanged) await loadBookings(form); return; }
      try {
        const p = await api(`/docs/prefill?vehicleId=${v.id}&from=${from.slice(0, 10)}&to=${to.slice(0, 10)}`);
        // На эти даты уже есть договор из отчёта группы — открыть его, а не делать второй
        const gn = form.querySelector('[data-dc-gnote]');
        if (gn) gn.innerHTML = !st.id && p.groupContract ? `<p class="dc-booking dc-booking--on">📥 ${esc(t('dc.grp.exists', { number: p.groupContract.number, client: p.groupContract.client || '—' }))}
          <button type="button" class="btn btn--small btn--primary" data-dc-open="${p.groupContract.id}">${esc(t('dc.grp.openIt'))}</button></p>` : '';
        if (p.quote?.total && agreedHolds(form)) {
          // Цена согласована (бронь по прошлому прайсу, отчёт группы) — оставляем её, показываем текущую
          form.elements.baseTotal.value = st.agreed.base;
          st.agreed.now = p.quote.total;
          st.quoteNote = agreedNote(st.agreed) || t('dc.priceFrom', { days: p.quote.days, total: money(st.agreed.base) });
        } else if (p.quote?.total) {
          form.elements.baseTotal.value = p.quote.total;
          // Залог «Прайса» — в батах: подставляем, если залог в батах или его ещё нет
          if (p.quote.deposit && (form.elements.depositCur.value === 'THB' || !num(form.elements.deposit.value))) {
            form.elements.deposit.value = p.quote.deposit;
            form.elements.depositCur.value = 'THB';
          }
          st.quoteNote = t('dc.priceFrom', { days: p.quote.days, total: money(p.quote.total) });
        } else st.quoteNote = t('dc.noPrice');
        if (note) note.textContent = st.quoteNote;
        recalc(form);
      } catch { /* цену впишут вручную */ }
      if (vehicleChanged) await loadBookings(form);
    }

    async function fillFromRequest(form, id) {
      if (!id) return;
      try {
        const p = await api(`/docs/prefill?requestId=${id}`);
        const r = p.request;
        if (!r) return;
        if (r.name) form.elements.r_name.value = r.name;
        if (r.phone) form.elements.r_phone.value = r.phone.startsWith('+') ? r.phone : `+${r.phone}`;
        if (r.from) form.elements.from.value = `${r.from}T12:00`;
        if (r.to) form.elements.to.value = `${r.to}T12:00`;
        form.elements.lang.value = r.lang;
        st.form.requestId = r.id;
        await refreshQuote(form, false);
      } catch { /* без заявки */ }
    }

    async function saveContract(form) {
      const { lang, data } = readContract(form);
      st.busy = true;
      try {
        const wasNew = !st.id;
        const r = await api('/docs/save', { body: { id: st.id, kind: 'contract', lang, data } });
        st.msg = { kind: 'ok', text: t(st.id ? 'dc.saved' : 'dc.created') };
        if (wasNew) {
          const n = await attachAiPhotos(r.id);
          if (n) st.msg = { kind: 'ok', text: `${t('dc.created')} ${t('dc.ai.photosAttached', { n })}` };
          resetAi();
        }
        await loadOne(r.id, false);
        await refreshList();
      } catch (err) {
        st.form = { ...st.form, ...data, lang };
        st.msg = { kind: 'error', text: errText(err) };
      }
      st.busy = false;
      ctx.rerender();
      window.scrollTo(0, 0);
    }

    async function refreshList() {
      try { st.list = await api(`/docs${st.q ? `?q=${encodeURIComponent(st.q)}` : ''}`); } catch { /* старый список */ }
    }

    async function saveSub(form) {
      const kind = form.dataset.dcSub;
      const g = (n) => form.elements[n]?.value ?? '';
      let data;
      if (kind === 'receipt') {
        data = { date: g('date'), method: g('method'), items: [
          { type: 'rent', thb: g('rent') }, { type: 'deposit', thb: g('deposit') }, { type: 'other', text: g('otherText'), thb: g('otherThb') }
        ].filter((x) => String(x.thb).trim()) };
      } else if (kind === 'return') {
        const c = st.one.contract.data;
        data = {
          at: g('at'), mileage: g('mileage'), fuel: g('fuel'), refundMethod: g('refundMethod'),
          equipment: c.equipment.map((e, i) => (form.elements[`req_${i}`] ? form.elements[`req_${i}`].checked : true)),
          damages: parseLines(g('damages')), deductions: parseLines(g('deductions'))
        };
      } else {
        const v = vehicleById(g('swapVehicle'));
        data = {
          date: g('date'),
          extension: form.elements.ext.checked ? { newReturn: g('newReturn'), perDay: g('extPerDay'), extraPrice: g('extraPrice'), paid: g('extPaid') } : null,
          swap: form.elements.swapOn.checked ? { vehicleId: v?.id || null, model: v?.model || '', plate: v?.plate || '', oldMileage: g('oldMileage'), newMileage: g('newMileage'), oldFuel: g('oldFuel'), newFuel: g('newFuel'), reason: g('reason') } : null
        };
      }
      try {
        await api('/docs/save', { body: { id: form.dataset.id ? Number(form.dataset.id) : null, kind, contractId: st.id, lang: st.one.contract.lang, data } });
        st.sub = null;
        st.msg = { kind: 'ok', text: t('dc.saved') };
        await loadOne(st.id, false);
        await refreshList();
      } catch (err) {
        st.msg = { kind: 'error', text: errText(err) };
      }
      ctx.rerender();
    }

    /* ------------------------------------------------------------ Выдача */

    /**
     * Окно «Выдать»: вопрос и для аренды — «Когда фактически выдали» (пусто — сейчас, любая прошлая дата и время,
     * время Бангкока). Выдали раньше и вносят позже — аренда в календаре с того времени, в группу — «entered later»
     */
    /** 🛒 Заказанные запчасти машины — «это не повреждение клиента» (как в «＋ Операция») */
    function partsKnown(vehicleId) {
      const car = vehicleId && ctx.car ? ctx.car(vehicleId) : null;
      const list = car?.parts || [];
      if (!list.length) return '';
      const what = list.map((o) => (o.items || []).map((i) => i.name).join(', ') || o.title).join('; ');
      return `<p class="op-parts">🛒 ${esc(t('op.partsKnown', { plate: car.plate || '', what }))}</p>`;
    }

    function issueDialog(id, ask, reserve, d) {
      let dlg = document.getElementById('dc-issuebox');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'dc-issuebox';
        dlg.className = 'sheet';
        document.body.append(dlg);
      }
      const nowLocal = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 16);
      const from = String(d.from || '');
      const fromLocal = /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(from) ? from.slice(0, 16) : (/^\d{4}-\d\d-\d\d$/.test(from) ? `${from}T12:00` : '');
      const fromBtn = !reserve && fromLocal && fromLocal < nowLocal
        ? `<button type="button" class="chip" data-dc-issuefrom="${esc(fromLocal)}">${esc(t('dc.issuedAtFrom', { at: `${dmy(fromLocal.slice(0, 10))} ${fromLocal.slice(11, 16)}` }))}</button>` : '';
      dlg.innerHTML = `<form class="sheet__body" method="dialog" novalidate>
        <h3>🔑 ${esc(t(reserve ? 'dc.issueReserve' : 'dc.issueRent'))}</h3>
        <p>${esc(ask)}</p>
        ${partsKnown(d.vehicleId)}
        ${reserve ? '' : `<label class="field"><span>${esc(t('dc.issuedAt'))}</span>
          <input class="search" type="datetime-local" name="issuedAt" max="${nowLocal}"></label>
          ${fromBtn ? `<div class="chips">${fromBtn}</div>` : ''}
          <p class="muted jr-small">${esc(t('dc.issuedAtTip'))}</p>`}
        <p class="md-status is-error" data-dc-issuemsg hidden></p>
        <div class="dc-actions"><button type="button" class="btn btn--primary" data-dc-issuego>${esc(t('dc.issueGo'))}</button>
          <button type="button" class="btn" data-dc-issuecancel>${esc(t('dc.cancel'))}</button></div></form>`;
      dlg.showModal();
      const input = dlg.querySelector('[name="issuedAt"]');
      const msg = dlg.querySelector('[data-dc-issuemsg]');
      const fb = dlg.querySelector('[data-dc-issuefrom]');
      if (fb) fb.onclick = () => { input.value = fb.dataset.dcIssuefrom; };
      dlg.querySelector('[data-dc-issuecancel]').onclick = () => dlg.close();
      dlg.querySelector('[data-dc-issuego]').onclick = async (e) => {
        const v = input?.value || '';
        if (v && !/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(v)) { msg.hidden = false; msg.textContent = t('dc.err.bad_issued_at'); return; }
        if (v && v.slice(0, 16) > nowLocal) { msg.hidden = false; msg.textContent = t('dc.err.bad_issued_at'); return; }
        e.target.disabled = true;
        try {
          const r = await api('/docs/issue', { body: { id, issuedAt: v ? `${v.slice(0, 16)}:00+07:00` : null } });
          dlg.close();
          st.msg = { kind: 'ok', text: t(r.kind === 'reserve' ? 'dc.issuedOkReserve' : 'dc.issuedOkRent') + (r.wa === 'sent' ? ` ${t('dc.toGroup')}` : r.wa === 'queued' ? ` ${t('dc.toGroupLater')}` : '') };
          if (st.id) await loadOne(st.id, false);
          await refreshList();
          ctx.rerender();
        } catch (err) {
          e.target.disabled = false;
          msg.hidden = false;
          msg.textContent = errText(err);
        }
      };
    }

    /* ------------------------------------------------------------ Подпись */

    function signDialog(id, who) {
      let dlg = document.getElementById('dc-sign');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'dc-sign';
        dlg.className = 'sheet dc-signbox';
        document.body.append(dlg);
      }
      dlg.innerHTML = `<div class="sheet__body">
        <h3>✍️ ${esc(t(`dc.signBy.${who}`))}</h3>
        <p class="muted jr-small">${esc(t(who === 'renter' ? 'dc.signHintClient' : 'dc.signHintStaff'))}</p>
        <canvas class="dc-pad"></canvas>
        <p class="md-status is-error" data-dc-signmsg hidden></p>
        <div class="dc-actions"><button type="button" class="btn btn--primary" data-dc-signsave>${esc(t('dc.signSave'))}</button>
          <button type="button" class="btn" data-dc-signclear>${esc(t('dc.signClear'))}</button><button type="button" class="btn" data-dc-signcancel>${esc(t('dc.cancel'))}</button></div></div>`;
      dlg.showModal();
      const canvas = dlg.querySelector('canvas');
      const g = canvas.getContext('2d');
      let drawn = false;
      let down = false;
      let last = null;
      const fit = () => {
        const r = canvas.getBoundingClientRect();
        const k = window.devicePixelRatio || 1;
        canvas.width = r.width * k;
        canvas.height = r.height * k;
        g.setTransform(k, 0, 0, k, 0, 0);
        Object.assign(g, { lineWidth: 2.4, lineCap: 'round', lineJoin: 'round', strokeStyle: '#0b1f6b' });
        drawn = false;
      };
      fit();
      const pt = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
      canvas.onpointerdown = (e) => { down = true; last = pt(e); canvas.setPointerCapture(e.pointerId); };
      canvas.onpointermove = (e) => { if (!down) return; const p = pt(e); g.beginPath(); g.moveTo(last.x, last.y); g.lineTo(p.x, p.y); g.stroke(); last = p; drawn = true; };
      canvas.onpointerup = () => { down = false; };
      canvas.onpointercancel = () => { down = false; };
      const msg = dlg.querySelector('[data-dc-signmsg]');
      dlg.querySelector('[data-dc-signclear]').onclick = () => { g.clearRect(0, 0, canvas.width, canvas.height); drawn = false; };
      dlg.querySelector('[data-dc-signcancel]').onclick = () => dlg.close();
      dlg.querySelector('[data-dc-signsave]').onclick = async (e) => {
        if (!drawn) { msg.hidden = false; msg.textContent = t('dc.signEmpty'); return; }
        e.target.disabled = true;
        try {
          await api('/docs/sign', { body: { id, who, png: canvas.toDataURL('image/png') } });
          dlg.close();
          st.msg = { kind: 'ok', text: t('dc.signed') };
          await loadOne(st.id, false);
          await refreshList();
          ctx.rerender();
        } catch (err) {
          e.target.disabled = false;
          msg.hidden = false;
          msg.textContent = errText(err);
        }
      };
    }

    /* ------------------------------------------------------------ События */

    async function act(fn, okText) {
      try {
        const r = await fn();
        st.msg = okText ? { kind: 'ok', text: typeof okText === 'function' ? okText(r) : okText } : st.msg;
        if (st.id) await loadOne(st.id, false);
        await refreshList();
      } catch (err) {
        st.msg = { kind: 'error', text: errText(err) };
      }
      ctx.rerender();
    }

    function onClick(event) {
      const el = event.target;
      if (!el.closest('.dc')) return false;
      if (el.closest('[data-dc-new]')) { openNew(); return true; }
      if (el.closest('[data-dc-group]')) { openGroup(); return true; }
      if (el.closest('[data-dc-gall]')) { groupCreate({ all: true }); return true; }
      const gc = el.closest('[data-dc-gcreate]');
      if (gc) { groupCreate({ refs: [gc.dataset.dcGcreate] }); return true; }
      const open = el.closest('[data-dc-open]');
      if (open) { ctx.pushStep?.(); st.view = 'edit'; st.sub = null; st.msg = null; st.quoteNote = null; loadOne(open.dataset.dcOpen).catch(() => { st.msg = { kind: 'error', text: t('app.loadFailed') }; ctx.rerender(); }); return true; }
      if (el.closest('[data-dc-back]')) { ctx.popStep?.(); backToList(); return true; }
      const pdf = el.closest('[data-dc-pdf]');
      if (pdf) { ctx.openFile(`/docs/pdf?id=${pdf.dataset.dcPdf}`); return true; }
      const sign = el.closest('[data-dc-sign]');
      if (sign) { const [id, who] = sign.dataset.dcSign.split(':'); signDialog(Number(id), who); return true; }
      const link = el.closest('[data-dc-link]');
      if (link) {
        const send = window.confirm(t('dc.linkAsk'));
        act(async () => {
          const r = await api('/docs/link', { body: { id: Number(link.dataset.dcLink), send } });
          try { await navigator.clipboard.writeText(r.url); } catch { /* показываем ниже */ }
          return r;
        }, (r) => (r.sentTo ? t('dc.linkSent', { to: r.sentTo }) : t('dc.linkCopied', { url: r.url })));
        return true;
      }
      const send = el.closest('[data-dc-send]');
      if (send) {
        const phone = st.one?.contract.data.renter?.phone || '';
        const to = window.prompt(t('dc.sendAsk'), phone);
        if (to === null) return true;
        send.disabled = true;
        act(() => api('/docs/send', { body: { id: Number(send.dataset.dcSend), phone: to } }), (r) => t('dc.sentOk', { to: r.to }));
        return true;
      }
      const del = el.closest('[data-dc-del]');
      if (del) {
        const id = Number(del.dataset.dcDel);
        const isContract = id === st.id;
        if (!window.confirm(t(isContract ? 'dc.deleteContractAsk' : 'dc.deleteAsk'))) return true;
        act(async () => {
          await api('/docs/delete', { body: { id } });
          if (isContract) { st.view = 'list'; st.id = null; st.one = null; }
        }, t('dc.deleted'));
        return true;
      }
      if (el.closest('[data-dc-airun]')) { runAi(); return true; }
      if (el.closest('[data-dc-vedit]')) {
        const form = el.closest('form');
        form.querySelector('[data-dc-vfields]').hidden = false;
        form.querySelector('[data-dc-vsum]').hidden = true;
        form.elements.color?.focus();
        return true;
      }
      const aidel = el.closest('[data-dc-aidel]');
      if (aidel) {
        st.ai.files.splice(Number(aidel.dataset.dcAidel), 1);
        st.ai.result = null;
        refreshAi();
        return true;
      }
      const review = el.closest('[data-dc-review]');
      if (review) {
        review.disabled = true;
        act(() => api('/discounts/review', { body: { id: Number(review.dataset.dcReview), action: 'ok' } }), t('dc.offPriceDone'));
        return true;
      }
      const charge = el.closest('[data-dc-charge]');
      if (charge) {
        const box = charge.closest('[data-dc-chargeform]');
        const thb = box.querySelector('[name="chargeThb"]').value;
        const note = box.querySelector('[name="chargeNote"]').value;
        charge.disabled = true;
        act(() => api('/discounts/review', { body: { id: Number(charge.dataset.dcCharge), action: 'charge', thb, note } }), t('dc.chargeSent'));
        return true;
      }
      const decide = el.closest('[data-dc-decide]');
      if (decide) {
        const [id, ok] = decide.dataset.dcDecide.split(':');
        decide.disabled = true;
        act(() => api('/discounts/decide', { body: { id: Number(id), approve: ok === '1' } }), t('dc.discDecided'));
        return true;
      }
      const issue = el.closest('[data-dc-issue]');
      if (issue) {
        const d = st.one.contract.data;
        const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
        const reserve = d.from && d.from.slice(0, 10) > today;
        const ask = t(reserve ? 'dc.issueAskReserve' : 'dc.issueAskRent', { vehicle: `${d.model || ''} · ${d.plate || ''}`, from: dmy(d.from?.slice(0, 10)), to: dmy(d.to?.slice(0, 10)), client: d.renter?.name || '—' });
        issueDialog(Number(issue.dataset.dcIssue), ask, reserve, d);
        return true;
      }
      const unissue = el.closest('[data-dc-unissue]');
      if (unissue) {
        if (!window.confirm(t('dc.unissueAsk'))) return true;
        act(() => api('/docs/unissue', { body: { id: Number(unissue.dataset.dcUnissue) } }), t('dc.unissued'));
        return true;
      }
      const subNew = el.closest('[data-dc-subnew]');
      if (subNew) { st.sub = { kind: subNew.dataset.dcSubnew, id: null, doc: null }; ctx.rerender(); return true; }
      const subEdit = el.closest('[data-dc-subedit]');
      if (subEdit) {
        api(`/docs/one?id=${subEdit.dataset.dcSubedit}`).then((r) => { st.sub = { kind: r.doc.kind, id: r.doc.id, doc: r.doc }; ctx.rerender(); }).catch(() => null);
        return true;
      }
      if (el.closest('[data-dc-subclose]')) { st.sub = null; ctx.rerender(); return true; }
      const xadd = el.closest('[data-dc-xadd]');
      if (xadd) { addExtra(xadd.closest('form'), xadd.dataset.dcXadd); return true; }
      const xdel = el.closest('[data-dc-xdel]');
      if (xdel) {
        const form = xdel.closest('form');
        const list = readExtras(form);
        list.splice(Number(xdel.dataset.dcXdel), 1);
        writeExtras(form, list);
        drawExtras(form);
        recalc(form);
        return true;
      }
      const useB = el.closest('[data-dc-usebooking]');
      if (useB) {
        const b = st.bookings.find((x) => x.opId === Number(useB.dataset.dcUsebooking));
        const form = useB.closest('form');
        if (b && form) applyBooking(form, b);
        return true;
      }
      if (el.closest('[data-dc-nobooking]')) { const form = el.closest('form'); if (form) dropBooking(form); return true; }
      const pdel = el.closest('[data-dc-photodel]');
      if (pdel) {
        const [id, index] = pdel.dataset.dcPhotodel.split(':').map(Number);
        if (window.confirm(t('dc.deletePhotoAsk'))) act(() => api('/docs/photo/delete', { body: { id, index } }));
        return true;
      }
      return false;
    }

    function onChange(event) {
      const el = event.target;
      if (!el.closest?.('.dc')) return false;
      if (el.matches('[data-dc-vehicle]')) { refreshQuote(el.form, true); return true; }
      if (el.matches('[data-dc-dates]')) { rebuildVehicles(el.form); refreshQuote(el.form, false); return true; }
      if (el.matches('[data-dc-money]')) { recalc(el.form); return true; }
      if (el.matches('[data-dc-request]')) { fillFromRequest(el.form, el.value); return true; }
      if (el.matches('[data-dc-caption]')) { st.photoCaption = el.value; return true; }
      if (el.matches('[data-dc-gauto]')) {
        api('/docs/group/settings', { body: { auto: el.checked } }).then((r) => { if (st.group) st.group.settings = r.settings; })
          .catch((err) => { el.checked = !el.checked; st.msg = { kind: 'error', text: errText(err) }; ctx.rerender(); });
        return true;
      }
      if (el.matches('[data-dc-aifiles]')) {
        const files = [...el.files];
        el.value = '';
        if (files.length) addAiFiles(files);
        return true;
      }
      if (el.matches('[data-dc-photos]')) {
        const files = [...el.files];
        if (!files.length) return true;
        (async () => {
          try {
            for (const file of files) {
              const blob = await ctx.prepareShot(file);
              await ctx.uploadImage(`/docs/photo?contract=${st.id}&caption=${encodeURIComponent(st.photoCaption)}`, blob);
            }
            st.msg = { kind: 'ok', text: t('dc.photosAdded', { n: files.length }) };
          } catch (err) {
            st.msg = { kind: 'error', text: errText(err) };
          }
          await loadOne(st.id, false);
          await refreshList();
          ctx.rerender();
        })();
        return true;
      }
      return false;
    }

    let searchTimer = null;
    function onInput(event) {
      // Поиск техники: номер или модель; одна подходящая — сразу выбрана
      if (event.target.matches?.('[data-dc-vfilter]')) {
        const form = event.target.form;
        const left = rebuildVehicles(form);
        const q = event.target.value.trim();
        if (q.length >= 3 && left.length === 1 && form.elements.vehicleId.value !== left[0].value) {
          form.elements.vehicleId.value = left[0].value;
          form.elements.vehicleId.dispatchEvent(new Event('input', { bubbles: true }));
          refreshQuote(form, true);
        }
        return true;
      }
      // Сотрудник поправил поле, в котором ИИ не был уверен, — подсветку снимаем
      if (event.isTrusted && event.target.classList?.contains('dc-ai-unsure')) event.target.classList.remove('dc-ai-unsure');
      if (event.target.matches?.('[data-dc-x]')) { updateExtra(event.target); return true; }
      // «Оплачено» вписали руками — больше не подставляем сами
      if (event.isTrusted && event.target.name === 'paid' && event.target.closest?.('[data-dc-form]')) delete event.target.dataset.auto;
      if (event.target.matches?.('[data-dc-money]')) { recalc(event.target.form); return true; }
      if (!event.target.matches?.('[data-dc-search]')) return false;
      st.q = event.target.value.trim();
      clearTimeout(searchTimer);
      searchTimer = setTimeout(async () => {
        await refreshList();
        const view = document.querySelector('.dc');
        if (view && st.view === 'list') {
          const pos = event.target.selectionStart;
          ctx.rerender();
          const input = document.querySelector('[data-dc-search]');
          if (input) { input.focus(); input.setSelectionRange(pos, pos); }
        }
      }, 350);
      return true;
    }

    function onSubmit(event) {
      const form = event.target;
      if (!form.closest?.('.dc')) return false;
      event.preventDefault();
      if (form.matches('[data-dc-form]')) { if (!st.busy) saveContract(form); return true; }
      if (form.matches('[data-dc-sub]')) { saveSub(form); return true; }
      return true;
    }

    /** Пока правят договор или открыт документ — фон вкладку не перерисовывает */
    const canRefresh = () => st.view === 'list' && !document.activeElement?.matches?.('[data-dc-search]');

    return {
      load, render, onClick, onChange, onInput, onSubmit, canRefresh, openNew, openNewFromDraft,
      // Пока договор грузится — «Загрузка…», а не форма прошлого (или пустого) договора
      openContract: (id) => { if (st.view !== 'edit') ctx.pushStep?.(); st.view = 'edit'; st.sub = null; st.msg = null; if (st.id !== Number(id)) { st.one = null; st.form = null; st.id = Number(id) || null; } loadOne(id).catch(() => null); },
      // «Назад» телефона: из договора — к списку
      back: () => { if (st.view !== 'edit' && st.view !== 'group') return false; backToList(); return true; }
    };
  }

  window.STAFF_DOCS = { create };
})();
