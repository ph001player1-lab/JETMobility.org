/*
 * «Парк»: карточки техники в портале (первоисточник; WS.Автопрокат сверяется).
 * Все, кому открыт «Парк», видят данные карточки (год, VIN, пробег, ТО, ремонт,
 * ответственный, комментарий). «Парк: меняет» (владелец и админ) — добавить,
 * изменить, перенести в архив (продана / списана / другое), вернуть из архива,
 * удалить ошибочную карточку. Тексты — i18n (vh.*).
 */
(function () {
  'use strict';

  const TYPES = ['scooter', 'motorcycle', 'car'];
  const TYPE_ICON = { scooter: '🛵', motorcycle: '🏍', car: '🚗' };
  const REPAIR = ['ok', 'needs_repair', 'in_repair'];
  const REASONS = ['sold', 'written_off', 'other'];
  // Кузов в «Игре» (картинка техники): пусто — по модели
  const CAR_BODIES = ['sedan', 'hatchback', 'suv', 'crossover', 'minivan', 'pickup'];
  const BIKE_BODIES = ['scooter', 'moto', 'bigbike'];
  const FIELDS = [
    ['plate', 'text', 20], ['type', 'type'], ['brand', 'text', 40], ['model', 'text', 60], ['clientModel', 'text', 60],
    ['year', 'text', 10], ['color', 'text', 30], ['body', 'body'], ['vin', 'text', 40], ['mileage', 'num'], ['repair', 'repair'], ['repairUntil', 'date'],
    ['serviceDate', 'date'], ['serviceKm', 'num'], ['nextServiceDate', 'date'], ['nextServiceKm', 'num'], ['taxUntil', 'date'], ['cascoUntil', 'date'],
    ['responsible', 'text', 60], ['inventoryDate', 'date'], ['comment', 'area', 2000]
  ];

  function create(ctx) {
    const { api, t, esc } = ctx;
    const VIEW_KEY = 'jm_fleet_view';
    const savedView = () => { try { return localStorage.getItem(VIEW_KEY) === 'table' ? 'table' : 'cards'; } catch { return 'cards'; } };
    const st = { dialog: null, msg: null, saving: false, archiveOpen: false, archiveMsg: null, view: savedView(), onlyProblems: false, onlyCheck: false, onlyExternal: false };
    // Клиент из базы в окне смены статуса: имя и телефон; его бронь этой техники — даты
    ctx.pick?.on('vh-client', (c) => {
      const form = document.querySelector('#vh-dialog [data-vh-status-form]');
      if (!form) return;
      const set = (name, value) => {
        const el = form.elements[name];
        if (!el) return;
        el.value = value ?? '';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      set('clientName', c.name);
      set('clientPhone', c.phone);
      const digitsOf = (p) => String(p || '').replace(/\D/g, '');
      const plate = digitsOf(st.dialog?.vehicle?.plate);
      if (c.booking && plate && (c.booking.plates || []).some((p) => digitsOf(p) === plate)) {
        if (form.elements.from && c.booking.from) set('from', c.booking.from.slice(0, 10));
        if (form.elements.to && c.booking.to) set('to', c.booking.to.slice(0, 10));
      }
    });
    const STATUS_KINDS = ['free', 'rent', 'reserve', 'service'];
    // Налог/ОСАГО, КАСКО и сервисная книжка (care.js)
    const care = window.STAFF_CARE.create({ api, t, esc, fleet: () => ctx.fleet() || {}, today: () => ctx.today(), rerender: () => ctx.rerender(), reload: () => ctx.reload() });
    const dm = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : '');
    const fleet = () => ctx.fleet() || {};
    const canEdit = () => Boolean(fleet().canEditFleet);
    const canCheck = () => Boolean(fleet().canCheck);
    // Проверка статуса этой техники: владелец, админ, менеджеры — любая; механик — где одна из сторон «сервис»
    const canCheckCar = (car) => canCheck() || Boolean(fleet().canCheckService && car?.serviceCheck);
    const keyOf = (plate) => String(plate || '').replace(/\D/g, '');
    const vehicles = () => fleet().vehicles || [];
    const byId = (id) => vehicles().find((v) => v.id === Number(id));
    const byPlate = (plate) => vehicles().find((v) => keyOf(v.plate) && keyOf(v.plate) === keyOf(plate));
    const nameOf = (v) => v.clientModel || `${v.brand} ${v.model}`.trim() || '—';
    const num = (n) => (n === null || n === undefined || n === '' ? '' : new Intl.NumberFormat('en-US').format(n));
    // Внешние парковки (у знакомых): где стоит техника, когда свободна
    const parkings = () => fleet().parkings || [];
    const parkingById = (id) => parkings().find((p) => p.id === Number(id)) || null;

    /* --------------------------------------------- Данные карточки (для всех) */

    /** Блок в раскрытой карточке WS-машины: данные из портала и кнопки */
    /** Кнопки в карточке: сменить статус, новый договор / открыть договор аренды */
    function cardActions(car) {
      const btns = [];
      if (ctx.canSetStatus() && car.vehicleId) btns.push(`<button type="button" class="btn btn--small btn--primary" data-vh-status="${car.vehicleId}">🔄 ${esc(t('fs.change'))}</button>`);
      if (ctx.canDocs() && car.renter?.contract) btns.push(`<button type="button" class="btn btn--small" data-vh-doc="${car.renter.contract.id}">📄 ${esc(t('fl.openContract', { no: car.renter.contract.number }))}</button>`);
      // «📊 Отчёт по машине»: доходы, все расходы и прибыль за период — владелец и админ
      if (ctx.isBoss?.() && ctx.openReport && car.vehicleId) btns.push(`<button type="button" class="btn btn--small" data-vh-report="${esc(car.plate)}">📊 ${esc(window.trRu('Отчёт по машине'))}</button>`);
      if (ctx.canDocsEdit() && car.vehicleId) btns.push(`<button type="button" class="btn btn--small" data-vh-newdoc="${car.id}">📄 ${esc(t('fl.newContract'))}</button>`);
      return btns.length ? `<div class="vh-card-actions">${btns.join('')}</div>` : '';
    }

    function cardBlock(car) {
      const v = car.vehicleId ? byId(car.vehicleId) : byPlate(car.plate);
      if (!v) {
        return `<div class="vh-block vh-block--missing">
          <p class="warn">⚠️ ${esc(t('vh.notInPortal'))}</p>
          ${canEdit() ? `<button type="button" class="btn btn--small btn--primary" data-vh-add-ws="${esc(car.id)}">＋ ${esc(t('vh.addFromWs'))}</button>` : ''}
        </div>`;
      }
      // «Сменить статус» — одна кнопка, вверху (внизу её не повторяем)
      return `<div class="vh-block">${cardActions(car)}${care.block(v)}${details(v)}${actions(v, { noStatus: Boolean(car.vehicleId) })}</div>`;
    }

    /** Инвестор машины — видят только владелец и админ (у них есть список инвесторов) */
    function investorName(v) {
      const p = (fleet().investors || []).find((x) => x.id === v.investorId);
      if (!p) return '';
      // Своя доля или условие у машины — помечаем, что это особое условие этой машины
      const pct = `${v.investorPercent ?? p.percent}%${v.investorPercent !== null && v.investorPercent !== undefined ? ` (${t('inv.neg.vehicle')})` : ''}`;
      const rule = `${t(`ac.neg.${v.investorNegative || p.negative || 'carry'}`)}${v.investorNegative ? ` (${t('inv.neg.vehicle')})` : ''}`;
      return `${p.name} · ${pct} · ${rule}`;
    }

    /** Инвестор машины — видно сразу (владельцу и админу): в карточке под статусом */
    function investorLine(car) {
      if (!canEdit()) return '';
      const v = car.vehicleId ? byId(car.vehicleId) : null;
      const text = v ? investorName(v) : '';
      return `<div class="vh-inv${text ? '' : ' vh-inv--none'}">📈 ${esc(t('vh.f.investor'))}: ${esc(text || t('vh.invNone'))}</div>`;
    }

    /** Стоит у знакомого: где, кто, телефон, карта; за сколько предупредить */
    function parkingLine(car) {
      const p = car.parking;
      const change = canEdit() && car.vehicleId
        ? ` · <button type="button" class="link" data-vh-pk-pick="${car.vehicleId}">${esc(t('pk.edit'))}</button>` : '';
      if (!p) return car.vehicleId ? `<div class="vh-park">🅿 ${esc(t('pk.stand'))}: 🏢 ${esc(t('pk.atOffice'))}${change}</div>` : '';
      const parts = [
        p.person ? esc(p.person) : '',
        p.phone ? `<a href="tel:${esc(p.phone.replace(/[^\d+]/g, ''))}">${esc(p.phone)}</a>` : '',
        p.mapUrl ? `<a href="${esc(p.mapUrl)}" target="_blank" rel="noopener">🗺 ${esc(t('pk.map'))}</a>` : '',
        p.inUse ? esc(t('pk.inUseShort', { h: p.leadHours })) : ''
      ].filter(Boolean);
      return `<div class="vh-park">🅿 ${esc(t('pk.line', { name: p.name }))}${parts.length ? ` · ${parts.join(' · ')}` : ''}${change}</div>`;
    }

    /**
     * 🛒 Заказ запчастей по машине (вкладка «Сервис»): машина ездит, деталь ждём — строка под статусом.
     * Кнопка «🛒 Заказать запчасти» — тем, кому открыт «Сервис» (механик, менеджер, владелец, админ)
     */
    function partsLine(car) {
      const list = car.parts || [];
      const canOrder = car.vehicleId && ctx.canParts?.();
      const day = (iso) => (iso ? dm(String(iso).slice(0, 10)) : '');
      const one = (o) => {
        const what = (o.items || []).map((i) => `${i.name}${i.qty > 1 ? ` ×${i.qty}` : ''}`).join(', ') || o.title;
        const late = o.stage === 'parts' && o.expected && o.expected < ctx.today();
        const when = o.stage === 'work' ? t('vh.parts.arrived')
          : o.stage === 'new' ? t('vh.parts.toOrder')
            : [o.orderedAt ? t('vh.parts.orderedOn', { day: day(new Date(Date.parse(o.orderedAt) + 7 * 3600000).toISOString()) }) : '', o.expected ? t(late ? 'vh.parts.late' : 'vh.parts.wait', { day: day(o.expected) }) : ''].filter(Boolean).join(', ');
        return `<button type="button" class="link vh-parts__one${late ? ' warn' : ''}" data-vh-parts-open="${o.id}">🛒 ${esc(t('vh.parts.line', { what }))}${when ? ` · ${esc(when)}` : ''}</button>`;
      };
      if (!list.length) return '';
      return `<div class="vh-parts">${list.map(one).join('<br>')}${canOrder ? ` · <button type="button" class="link" data-vh-parts="${car.vehicleId}">＋ ${esc(t('vh.parts.more'))}</button>` : ''}</div>`;
    }
    const partsButton = (car) => (car.vehicleId && ctx.canParts?.() ? `<button type="button" class="btn btn--small" data-vh-parts="${car.vehicleId}">🛒 ${esc(t('vh.parts.order'))}</button>` : '');

    /** Окно «Где стоит техника»: у офиса или одно из мест; «＋ Новое место» — форма места, потом снова сюда */
    function parkingPick(d) {
      const v = byId(d.vehicleId) || {};
      const cur = d.chosen === undefined ? (v.parkingId || null) : d.chosen;
      const list = parkings().filter((p) => !p.archived || p.id === v.parkingId);
      const opt = (value, text, sub) => `<label class="pk-pick"><input type="radio" name="parkingId" value="${value || ''}"${(value || null) === cur ? ' checked' : ''}>
          <span>${text}${sub ? `<br><small class="muted">${sub}</small>` : ''}</span></label>`;
      return `
        <form class="sheet__body vh-form" data-vh-pkpick-form novalidate>
          <div class="sheet__head">
            <div><div class="muted">${esc(nameOf(v))} <span class="car__plate">${esc(v.plate || '')}</span></div><h2>🅿 ${esc(t('pk.pickTitle'))}</h2></div>
            <button type="button" class="icon-btn icon-btn--plain" data-vh-close aria-label="${esc(t('vh.close'))}">×</button>
          </div>
          <div class="pk-picks">
            ${opt(null, `🏢 ${esc(t('pk.office'))}`)}
            ${list.map((p) => opt(p.id, `🅿 ${esc(p.name)}`, [p.person, p.phone].filter(Boolean).map(esc).join(' · '))).join('')}
          </div>
          <div class="vh-actions"><button type="button" class="btn btn--small" data-vh-pk-new="${esc(d.vehicleId)}">＋ ${esc(t('pk.newPlace'))}</button></div>
          <div data-vh-dmsg>${st.msg ? `<p class="vh-msg vh-msg--${st.msg.kind}" role="status">${esc(st.msg.text)}</p>` : ''}</div>
          <div class="vh-actions">
            <button type="submit" class="btn btn--primary">${esc(t('vh.save'))}</button>
            <button type="button" class="btn" data-vh-close>${esc(t('vh.cancel'))}</button>
          </div>
        </form>`;
    }

    async function saveParkingPick(form) {
      const vehicleId = st.dialog?.vehicleId;
      const raw = form.querySelector('input[name=parkingId]:checked')?.value || '';
      st.saving = true;
      st.msg = null;
      refreshDialogMsg();
      try {
        await api('/fleet/parking', { body: { vehicleId, parkingId: raw ? Number(raw) : null } });
        st.saving = false;
        await ctx.reload();
        closeDialog();
      } catch (err) {
        st.saving = false;
        st.msg = { kind: 'error', text: t(err.code === 'bad_parking' ? 'pk.err.parking' : 'vh.err.failed') };
        refreshDialogMsg();
      }
    }

    /** Окно «Внешние парковки»: места, техника на каждом; добавить и изменить — «Парк: меняет» */
    function parkingsView(d) {
      const list = d.list || [];
      const active = list.filter((p) => !p.archived);
      const archived = list.filter((p) => p.archived);
      const carsAt = (id) => vehicles().filter((v) => v.parkingId === id);
      const item = (p) => `<li class="pk-item${p.archived ? ' pk-item--off' : ''}">
          <div class="pk-item__head"><b>🅿 ${esc(p.name)}</b>
            ${canEdit() ? `<span class="pk-item__btns">
              ${p.archived ? `<button type="button" class="link" data-vh-pk-restore="${p.id}">${esc(t('pk.restore'))}</button>`
                : `<button type="button" class="link" data-vh-pk-edit="${p.id}">${esc(t('pk.edit'))}</button>
                   <button type="button" class="link" data-vh-pk-archive="${p.id}">${esc(t('pk.archive'))}</button>`}</span>` : ''}</div>
          <div class="muted jr-small">${[p.person, p.phone, p.inUse ? t('pk.inUseShort', { h: p.leadHours }) : t('pk.notInUse')].filter(Boolean).map(esc).join(' · ')}
            ${p.mapUrl ? ` · <a href="${esc(p.mapUrl)}" target="_blank" rel="noopener">🗺 ${esc(t('pk.map'))}</a>` : ''}</div>
          ${p.note ? `<div class="jr-small">${esc(p.note)}</div>` : ''}
          <div class="jr-small">${carsAt(p.id).length ? carsAt(p.id).map((v) => `<span class="pk-car">${TYPE_ICON[v.type] || ''} ${esc(nameOf(v))} <span class="car__plate">${esc(v.plate)}</span></span>`).join(' ') : `<span class="muted">${esc(t('pk.noVehicles'))}</span>`}</div>
        </li>`;
      return `
        <div class="sheet__body vh-form">
          <div class="sheet__head">
            <div><div class="muted">${esc(t('tab.fleet'))}</div><h2>🅿 ${esc(t('pk.title'))}</h2></div>
            <button type="button" class="icon-btn icon-btn--plain" data-vh-close aria-label="${esc(t('vh.close'))}">×</button>
          </div>
          <p class="muted jr-small">${esc(t('pk.tip'))}</p>
          ${st.msg ? `<p class="vh-msg vh-msg--${st.msg.kind}" role="status">${esc(st.msg.text)}</p>` : ''}
          ${d.loading ? `<p class="muted">${esc(t('app.loading'))}</p>` : active.length ? `<ul class="pk-list">${active.map(item).join('')}</ul>` : `<p class="muted">${esc(t('pk.empty'))}</p>`}
          ${canEdit() ? `<div class="vh-actions"><button type="button" class="btn btn--small btn--primary" data-vh-pk-edit="new">＋ ${esc(t('pk.add'))}</button></div>` : ''}
          ${archived.length ? `<details class="pk-arch"><summary class="muted">${esc(t('pk.archived', { n: archived.length }))}</summary><ul class="pk-list">${archived.map(item).join('')}</ul></details>` : ''}
        </div>`;
    }

    function parkingForm(d) {
      const p = d.parking || { inUse: true, leadHours: 24 };
      const inp = (name, value, extra = '') => `<label class="field"><span>${esc(t(`pk.f.${name}`))}</span><input class="search" name="${name}" value="${esc(value ?? '')}"${extra} autocomplete="off"></label>`;
      return `
        <form class="sheet__body vh-form" data-vh-pk-form novalidate>
          <div class="sheet__head">
            <div><div class="muted">🅿 ${esc(t('pk.title'))}</div><h2>${esc(p.id ? p.name : t('pk.add'))}</h2></div>
            <button type="button" class="icon-btn icon-btn--plain" data-vh-close aria-label="${esc(t('vh.close'))}">×</button>
          </div>
          <div class="vh-grid">
            ${inp('name', p.name, ' maxlength="60" required placeholder="' + esc(t('pk.f.namePh')) + '"')}
            ${inp('person', p.person, ' maxlength="60"')}
            ${inp('phone', p.phone, ' maxlength="40" inputmode="tel"')}
            ${inp('mapUrl', p.mapUrl, ' maxlength="300" placeholder="https://maps.app.goo.gl/…"')}
            <label class="field"><span>${esc(t('pk.f.leadHours'))}</span><input class="search" name="leadHours" inputmode="numeric" value="${esc(p.leadHours ?? 24)}"></label>
            <label class="field pk-check"><input type="checkbox" name="inUse"${p.inUse ? ' checked' : ''}> <span>${esc(t('pk.f.inUse'))}</span></label>
            <label class="field vh-wide"><span>${esc(t('pk.f.note'))}</span><textarea class="search" name="note" rows="2" maxlength="500">${esc(p.note || '')}</textarea></label>
          </div>
          <div data-vh-dmsg></div>
          <div class="vh-actions">
            <button type="submit" class="btn btn--primary">${esc(t('vh.save'))}</button>
            ${d.back ? `<button type="button" class="btn" data-vh-pk-pick="${esc(d.back)}">${esc(t('vh.cancel'))}</button>`
              : `<button type="button" class="btn" data-vh-parkings>${esc(t('vh.cancel'))}</button>`}
          </div>
        </form>`;
    }

    async function openParkings() {
      // сообщение (сохранено / ошибка) остаётся видно, пока окно перерисовывается
      openDialog({ type: 'parkings', loading: true, list: parkings() }, true);
      try {
        const data = await api('/parkings');
        if (st.dialog?.type === 'parkings') openDialog({ type: 'parkings', list: data.parkings || [] }, true);
      } catch {
        if (st.dialog?.type === 'parkings') openDialog({ type: 'parkings', list: parkings() }, true);
      }
    }

    async function saveParkingForm(form) {
      const data = Object.fromEntries(new FormData(form));
      data.inUse = Boolean(form.elements.inUse.checked);
      if (st.dialog?.parking?.id) data.id = st.dialog.parking.id;
      st.saving = true;
      st.msg = null;
      refreshDialogMsg();
      try {
        const res = await api('/parkings/save', { body: data });
        st.saving = false;
        await ctx.reload();
        st.msg = { kind: 'ok', text: t('pk.saved', { name: data.name }) };
        const back = st.dialog?.back;
        // новое место из окна «Где стоит техника» — вернуться туда, новое место уже выбрано
        if (back) openDialog({ type: 'pkpick', vehicleId: back, chosen: res?.parking?.id || null }, true);
        else await openParkings();
        st.msg = null;
      } catch (err) {
        st.saving = false;
        st.msg = { kind: 'error', text: t({ name_required: 'pk.err.name', bad_map_url: 'pk.err.map' }[err.code] || 'vh.err.failed') };
        refreshDialogMsg();
      }
    }

    async function archiveParkingItem(id, archived) {
      try {
        await api('/parkings/archive', { body: { id: Number(id), archived } });
        await ctx.reload();
        st.msg = null;
      } catch (err) {
        st.msg = { kind: 'error', text: t(err.code === 'has_vehicles' ? 'pk.err.hasVehicles' : 'vh.err.failed') };
      }
      await openParkings();
      st.msg = null;
    }

    /** Колонка «Инвестор» в таблице — владельцу и админу всегда («компания», если инвестора нет) */
    const showInvestorCol = () => canEdit();

    /** «📷 с фото, 14.12»: значение Аналитик прочитал с фото группы; миниатюра открывает фото */
    function photoMark(v, field) {
      const m = fleet().photoMarks?.[v.id]?.[field];
      if (!m) return '';
      const fuel = field === 'mileage' && m.fuel ? ` · ⛽ ${esc(t(`vh.fuel.${m.fuel}`))}` : '';
      const img = m.mediaId ? `<img data-zoom src="${esc(window.WaMedia.small(m.mediaId))}" data-full="${esc(window.WaMedia.url(m.mediaId))}" alt="" loading="lazy">` : '';
      return ` <span class="vh-pmark" title="${esc(t('vh.photoMarkHint'))}">${img}📷 ${esc(t('vh.photoMark', { d: dm(new Date(m.at).toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' })) }))}${fuel}</span>`;
    }

    function details(v) {
      const rows = [
        [t('vh.f.brandModel'), `${v.brand} ${v.model}`.trim()],
        [t('vh.f.year'), v.year, 'year'], [t('vh.f.color'), v.color, 'color'],
        [t('vh.f.body'), v.body ? t(`body.${v.body}`) : v.bodyAuto ? t('vh.body.auto', { name: t(`body.${v.bodyAuto}`) }) : ''], [t('vh.f.vin'), v.vin, 'vin'],
        [t('vh.f.mileage'), v.mileage !== null ? `${num(v.mileage)} ${t('vh.km')}` : '', 'mileage'],
        [t('vh.f.service'), [v.serviceDate && ctx.shortDate(v.serviceDate), v.serviceKm !== null && `${num(v.serviceKm)} ${t('vh.km')}`].filter(Boolean).join(' · ')],
        [t('vh.f.nextService'), [v.nextServiceDate && ctx.shortDate(v.nextServiceDate), v.nextServiceKm !== null && `${num(v.nextServiceKm)} ${t('vh.km')}`].filter(Boolean).join(' · ')],
        [t('vh.f.responsible'), v.responsible], [t('vh.f.inventoryDate'), v.inventoryDate && ctx.shortDate(v.inventoryDate)],
        [t('vh.f.investor'), investorName(v)],
        [t('vh.f.parkingId'), v.parkingId ? `🅿 ${parkingById(v.parkingId)?.name || '—'}` : ''],
        [t('vh.f.comment'), v.comment]
      ].filter(([, value]) => value);
      return `
        ${v.repair !== 'ok' ? `<p class="vh-repair">🔧 ${esc(t(`vh.repair.${v.repair}`))}${v.repairUntil ? ` · ${esc(t('vh.repairUntilShort', { date: dm(v.repairUntil) }))}` : ''}</p>` : ''}
        ${rows.length ? `<dl class="vh-dl">${rows.map(([k, value, field]) => `<dt>${esc(k)}</dt><dd>${esc(value)}${field ? photoMark(v, field) : ''}</dd>`).join('')}</dl>` : ''}`;
    }

    function actions(v, { noStatus = false } = {}) {
      const model = nameOf(v);
      const buttons = [
        ctx.canSetStatus() && !noStatus ? `<button type="button" class="btn btn--small btn--primary" data-vh-status="${v.id}">🔄 ${esc(t('fs.change'))}</button>` : '',
        canEdit() ? `<button type="button" class="btn btn--small" data-vh-edit="${v.id}">✏️ ${esc(t('vh.edit'))}</button>` : '',
        ctx.canEditModel() ? `<button type="button" class="btn btn--small" data-vh-model="${esc(model)}">🖼 ${esc(t('vh.photoDesc'))}</button>` : '',
        canEdit() ? `<button type="button" class="btn btn--small" data-vh-archive="${v.id}">🗄 ${esc(t('vh.toArchive'))}</button>` : '',
        ctx.isBoss?.() ? `<button type="button" class="btn btn--small" data-vh-plate="${v.id}">🔁 ${esc(t('vh.plateChange'))}</button>` : ''
      ].filter(Boolean);
      return buttons.length ? `<div class="vh-actions">${buttons.join('')}</div>` : '';
    }

    /* ---------------------------------------- Вкладка: кнопка, «нет в WS», архив */

    function toolbar() {
      if (!canEdit()) return '';
      return `<div class="vh-toolbar"><button type="button" class="btn btn--small btn--primary" data-vh-new>＋ ${esc(t('vh.add'))}</button>
        ${st.msg && !st.dialog ? `<span class="vh-msg vh-msg--${st.msg.kind}" role="status">${esc(st.msg.text)}</span>` : ''}</div>`;
    }

    /** Техника из портала, которой нет в WS.Автопрокат (или WS не подключён) */
    function renderNotInWs(q) {
      const wsKeys = new Set((fleet().cars || []).map((c) => keyOf(c.plate)));
      const query = String(q || '').trim().toLowerCase();
      const list = vehicles().filter((v) => !wsKeys.has(keyOf(v.plate)))
        .filter((v) => !query || [v.plate, nameOf(v), v.brand, v.model, ...(v.oldPlates || [])].some((x) => String(x || '').toLowerCase().includes(query)));
      if (!list.length) return '';
      const items = list.map((v) => `
        <article class="card car vh-card" data-vh-card="${v.id}">
          <div class="car__head">
            <div class="row__main">
              <div class="car__title">${esc(nameOf(v))}</div>
              <div><span class="car__plate">${esc(v.plate || '—')}</span>${wasLine(v.id)}<span class="muted" style="font-size:13px">${TYPE_ICON[v.type] || ''} ${esc(v.type ? t(`type.${v.type}`) : '')}</span></div>
            </div>
          </div>
          <div class="vh-block">${care.block(v)}${details(v)}${actions(v)}</div>
        </article>`).join('');
      return `<section class="vh-nows">
        <h3 class="section-title">${esc(t('vh.notInWs', { n: list.length }))}</h3>
        <p class="muted jr-small">${esc(t('vh.notInWsTip'))}</p>
        <div class="list">${items}</div>
      </section>`;
    }

    function renderArchive() {
      if (!canEdit()) return '';
      const list = fleet().sold || [];
      const rows = list.map((r) => {
        const name = `${r.model || r.wsModel || ''} #${r.plate}`.trim();
        const what = [t(`vh.reason.${r.reason || 'sold'}`), r.soldOn ? ctx.shortDate(r.soldOn) : '', r.price ? ctx.money(r.price) : '', r.note].filter(Boolean).join(' · ');
        return `<li>
          <b>${esc(name)}</b> <span class="muted">${esc(what)}</span>
          <span class="sold-actions">
            <button type="button" class="link" data-vh-archive-edit="${esc(r.plate)}">${esc(t('vh.archiveEdit'))}</button>
            <button type="button" class="link" data-vh-restore="${esc(r.plate)}">${esc(t('vh.restore'))}</button>
          </span>
        </li>`;
      }).join('');
      return `
        <details class="card sold-box" data-vh-archive-box${st.archiveOpen ? ' open' : ''}>
          <summary><b>${esc(t('vh.archiveTitle', { n: list.length }))}</b></summary>
          ${st.archiveMsg ? `<p class="md-status is-${st.archiveMsg.kind}" role="status">${esc(st.archiveMsg.text)}</p>` : ''}
          ${list.length ? `<ul class="sold-list">${rows}</ul>` : `<p class="muted">${esc(t('vh.archiveEmpty'))}</p>`}
        </details>`;
    }

    /* ------------------------------------------------------------- Окно */

    function dialogEl() {
      let dlg = document.getElementById('vh-dialog');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'vh-dialog';
        dlg.className = 'sheet vh-sheet';
        document.body.append(dlg);
        dlg.addEventListener('close', () => { st.dialog = null; });
      }
      return dlg;
    }

    function openDialog(d, keepMsg = false) {
      st.dialog = d;
      if (!keepMsg) st.msg = null;
      const dlg = dialogEl();
      dlg.innerHTML = d.type === 'parkings' ? parkingsView(d) : d.type === 'parking' ? parkingForm(d) : d.type === 'pkpick' ? parkingPick(d)
        : d.type === 'check' ? checkForm(d) : d.type === 'status' ? statusForm(d) : d.type === 'plate' ? plateForm(d) : d.kind === 'archive' ? archiveForm(d) : vehicleForm(d);
      if (!dlg.open) dlg.showModal();
      dlg.querySelector('input:not([type=hidden]), select, textarea')?.focus();
    }

    function refreshDialogMsg() {
      const box = document.querySelector('#vh-dialog [data-vh-dmsg]');
      if (box) box.innerHTML = st.msg ? `<p class="vh-msg vh-msg--${st.msg.kind}" role="status">${esc(st.msg.text)}</p>` : '';
      document.querySelectorAll('#vh-dialog button[type=submit]').forEach((b) => { b.disabled = st.saving; });
    }

    function closeDialog() {
      const dlg = document.getElementById('vh-dialog');
      if (dlg?.open) dlg.close();
      st.dialog = null;
    }

    function field([name, kind, max], v) {
      const value = v[name] ?? '';
      const label = `<span>${esc(t(`vh.f.${name}`))}${name === 'plate' || name === 'type' ? ' *' : ''}</span>`;
      if (kind === 'type') {
        return `<label class="field">${label}<select class="search" name="type">${['', ...TYPES].map((x) => `<option value="${x}"${x === value ? ' selected' : ''}>${x ? `${TYPE_ICON[x]} ${esc(t(`type.${x}`))}` : '—'}</option>`).join('')}</select></label>`;
      }
      if (kind === 'repair') {
        return `<label class="field">${label}<select class="search" name="repair">${REPAIR.map((x) => `<option value="${x}"${x === (value || 'ok') ? ' selected' : ''}>${esc(t(`vh.repair.${x}`))}</option>`).join('')}</select></label>`;
      }
      if (kind === 'body') {
        const opt = (x) => `<option value="${x}"${x === value ? ' selected' : ''}>${esc(t(`body.${x}`))}</option>`;
        const auto = v.bodyAuto ? t('vh.body.auto', { name: t(`body.${v.bodyAuto}`) }) : t('vh.body.autoNew');
        return `<label class="field">${label}<select class="search" name="body"><option value=""${value ? '' : ' selected'}>${esc(auto)}</option>
          <optgroup label="${esc(t('vh.body.cars'))}">${CAR_BODIES.map(opt).join('')}</optgroup>
          <optgroup label="${esc(t('vh.body.bikes'))}">${BIKE_BODIES.map(opt).join('')}</optgroup></select></label>`;
      }
      if (kind === 'area') return `<label class="field vh-wide">${label}<textarea class="search" name="${name}" rows="3" maxlength="${max}">${esc(value)}</textarea></label>`;
      const type = kind === 'date' ? 'date' : 'text';
      const extra = kind === 'num' ? ' inputmode="numeric"' : max ? ` maxlength="${max}"` : '';
      const list = name === 'clientModel' ? ' list="vh-models"' : name === 'brand' ? ' list="vh-brands"' : '';
      if (name === 'plate' && v.id) {
        // Другой госномер — кнопкой «🔁 Сменить госномер»: там история машины переходит на новый номер
        return `<label class="field">${label}<input class="search" type="text" name="plate" value="${esc(value)}" readonly>
          <small class="muted">${esc(t(ctx.isBoss?.() ? 'vh.plateReadonlyBoss' : 'vh.plateReadonly'))}</small></label>`;
      }
      return `<label class="field">${label}<input class="search" type="${type}" name="${name}" value="${esc(value === null ? '' : String(value))}"${extra}${list} autocomplete="off"></label>`;
    }

    /** Прежние госномера машины (🔁 Сменить госномер): ['9534'] */
    const oldPlates = (vehicleId) => byId(vehicleId)?.oldPlates || [];
    const wasLine = (vehicleId) => {
      const list = oldPlates(vehicleId);
      return list.length ? `<span class="muted jr-small vh-was">${esc(t('vh.plateWas', { plates: list.join(', ') }))}</span>` : '';
    };

    /** 🔁 Сменить госномер (владелец и админ): табличку поменяли, машина та же */
    function plateForm(d) {
      const v = d.vehicle;
      return `
        <form class="sheet__body vh-form" data-vh-plate-form novalidate>
          <div class="sheet__head">
            <div><div class="muted">${esc(nameOf(v))} <span class="car__plate">${esc(v.plate)}</span></div><h2>🔁 ${esc(t('vh.plateTitle'))}</h2></div>
            <button type="button" class="icon-btn icon-btn--plain" data-vh-close aria-label="${esc(t('vh.close'))}">×</button>
          </div>
          <p class="jr-small">${esc(t('vh.plateTip', { old: v.plate }))}</p>
          <div class="vh-grid">
            <label class="field"><span>${esc(t('vh.plateNew'))} *</span><input class="search" type="text" name="plate" maxlength="20" autocomplete="off" required></label>
          </div>
          <p class="muted jr-small">${esc(t('vh.plateWsHint', { old: v.plate }))}</p>
          <div data-vh-dmsg></div>
          <div class="vh-actions">
            <button type="submit" class="btn btn--primary">🔁 ${esc(t('vh.plateSave'))}</button>
            <button type="button" class="btn" data-vh-close>${esc(t('vh.cancel'))}</button>
          </div>
        </form>`;
    }

    async function savePlate(form) {
      const d = st.dialog;
      const plate = String(new FormData(form).get('plate') || '').trim();
      st.saving = true;
      st.msg = null;
      refreshDialogMsg();
      try {
        const r = await api('/fleet/plate', { body: { id: d.vehicle.id, plate } });
        st.saving = false;
        closeDialog();
        st.msg = { kind: 'ok', text: t('vh.plateDone', { old: r.oldPlate, plate: r.newPlate }) };
        await ctx.reload();
      } catch (err) {
        st.saving = false;
        st.msg = { kind: 'error', text: t({ plate_required: 'vh.err.plate', same_plate: 'vh.err.plateSame', plate_taken: 'vh.err.taken', plate_was_other: 'vh.err.plateWasOther', forbidden: 'vh.err.plateBoss' }[err.code] || 'vh.err.failed') };
        refreshDialogMsg();
      }
    }

    /** Чья машина (кабинет инвестора) и особая доля для неё — владелец и админ */
    function investorFields(v) {
      if (!canEdit()) return '';
      const list = fleet().investors || [];
      const now = v.id && investorName(v);
      // Инвесторов ещё нет — поле всё равно показываем и подсказываем, где их завести
      if (!list.length) {
        return `
        <label class="field"><span>${esc(t('vh.f.investor'))}</span><select class="search" name="investorId" disabled><option value="">${esc(t('vh.f.investorNone'))}</option></select></label>
        <p class="muted jr-small vh-inv-hint">${esc(t('vh.invHint'))}</p>`;
      }
      const options = list.map((p) => `<option value="${p.id}"${p.id === v.investorId ? ' selected' : ''}>${esc(p.name)} (${p.percent}%)</option>`).join('');
      return `
        ${now ? `<p class="vh-inv vh-wide">📈 ${esc(t('vh.invNow', { text: now }))}</p>` : ''}
        <label class="field"><span>${esc(t('vh.f.investor'))}</span><select class="search" name="investorId"><option value="">${esc(t('vh.f.investorNone'))}</option>${options}</select></label>
        <label class="field"><span>${esc(t('vh.f.investorPercent'))}</span><input class="search" name="investorPercent" inputmode="decimal" value="${esc(v.investorPercent ?? '')}" placeholder="${esc(t('vh.f.investorPercentPh'))}"></label>
        <label class="field"><span>${esc(t('vh.f.negative'))}</span><select class="search" name="investorNegative">
          ${['', 'carry', 'zero'].map((x) => `<option value="${x}"${(v.investorNegative || '') === x ? ' selected' : ''}>${esc(t(x ? `ac.neg.${x}` : 'vh.neg.inherit'))}</option>`).join('')}</select></label>`;
    }

    /** Где стоит, когда свободна: у офиса или на внешней парковке (у знакомого) */
    function parkingField(v) {
      const list = parkings().filter((p) => !p.archived || p.id === v.parkingId);
      const options = list.map((p) => `<option value="${p.id}"${p.id === v.parkingId ? ' selected' : ''}>🅿 ${esc(p.name)}${p.person ? ` (${esc(p.person)})` : ''}</option>`).join('');
      return `<label class="field"><span>${esc(t('vh.f.parkingId'))}</span><select class="search" name="parkingId">
          <option value="">🏢 ${esc(t('pk.office'))}</option>${options}</select>
        ${list.length ? '' : `<small class="muted">${esc(t('pk.noneHint'))}</small>`}</label>`;
    }

    function vehicleForm(d) {
      const v = d.vehicle || {};
      const models = [...new Set(vehicles().map(nameOf).concat(ctx.catalogModels()))].filter(Boolean).sort();
      const brands = [...new Set(vehicles().map((x) => x.brand).filter(Boolean))].sort();
      return `
        <form class="sheet__body vh-form" data-vh-form novalidate>
          <div class="sheet__head">
            <div><div class="muted">${esc(t(v.id ? 'vh.editTitle' : 'vh.addTitle'))}</div><h2>${esc(v.id ? `${nameOf(v)} · ${v.plate}` : t('vh.newVehicle'))}</h2></div>
            <button type="button" class="icon-btn icon-btn--plain" data-vh-close aria-label="${esc(t('vh.close'))}">×</button>
          </div>
          <p class="muted jr-small">${esc(t('vh.formTip'))}</p>
          <div class="vh-grid">${FIELDS.slice(0, 6).map((f) => field(f, v)).join('')}${investorFields(v)}${parkingField(v)}${FIELDS.slice(6).map((f) => field(f, v)).join('')}</div>
          <datalist id="vh-models">${models.map((m) => `<option value="${esc(m)}"></option>`).join('')}</datalist>
          <datalist id="vh-brands">${brands.map((m) => `<option value="${esc(m)}"></option>`).join('')}</datalist>
          <div data-vh-dmsg></div>
          <div class="vh-actions">
            <button type="submit" class="btn btn--primary">${esc(t('vh.save'))}</button>
            <button type="button" class="btn" data-vh-close>${esc(t('vh.cancel'))}</button>
            ${v.id ? `<button type="button" class="btn btn--danger-text vh-del" data-vh-delete="${v.id}">${esc(t('vh.delete'))}</button>` : ''}
          </div>
          ${v.updatedAt ? `<p class="muted jr-small">${esc(t('vh.updated', { at: ctx.dateTime(v.updatedAt), by: v.updatedBy || '—' }))}</p>` : ''}
        </form>`;
    }

    function archiveForm(d) {
      const r = d.entry || {};
      return `
        <form class="sheet__body vh-form" data-vh-archive-form novalidate>
          <div class="sheet__head">
            <div><div class="muted">${esc(t('vh.toArchive'))}</div><h2>${esc(`${d.name} · ${d.plate}`)}</h2></div>
            <button type="button" class="icon-btn icon-btn--plain" data-vh-close aria-label="${esc(t('vh.close'))}">×</button>
          </div>
          <p class="muted jr-small">${esc(t('vh.archiveTip'))}</p>
          <div class="vh-grid">
            <label class="field"><span>${esc(t('vh.reasonLabel'))}</span><select class="search" name="reason">
              ${REASONS.map((x) => `<option value="${x}"${x === (r.reason || 'sold') ? ' selected' : ''}>${esc(t(`vh.reason.${x}`))}</option>`).join('')}</select></label>
            <label class="field"><span>${esc(t('vh.archiveDate'))}</span><input class="search" type="date" name="date" value="${esc(r.soldOn || ctx.today())}"></label>
            <label class="field"${(r.reason || 'sold') === 'sold' ? '' : ' hidden'}><span>${esc(t('vh.salePrice'))}</span><input class="search" name="price" inputmode="numeric" value="${esc(r.price ?? '')}" placeholder="350000"></label>
            <label class="field"><span>${esc(t('vh.note'))}</span><input class="search" name="note" maxlength="300" value="${esc(r.note || '')}"></label>
          </div>
          <div data-vh-dmsg></div>
          <div class="vh-actions">
            <button type="submit" class="btn btn--primary">${esc(t('vh.archiveSave'))}</button>
            <button type="button" class="btn" data-vh-close>${esc(t('vh.cancel'))}</button>
          </div>
        </form>`;
    }

    /* ------------------------------------------- Проблемы, вид, таблица */

    /** Значки «что сделать» — в карточке и в таблице */
    function problemBadges(car, compact = false) {
      const list = car.problems || [];
      if (!list.length) return compact ? '<span class="vh-ok" title="OK">✓</span>' : '';
      return `<span class="vh-probs">${list.map((p) => {
        const name = (x) => (['free', 'rent', 'reserve', 'service'].includes(x) ? ctx.statusName(x) : x || '');
        // Первые 3 рабочих часа расхождение «ждёт WS» (его вносят с опозданием) — жёлтым
        const code = p.code === 'needs_check' ? `needs_check${p.portal ? '' : '_ws'}${p.wait ? '_wait' : ''}` : ['until_diff', 'booking_dates'].includes(p.code) && p.wait ? `${p.code}_wait` : p.code;
        const text = p.code === 'booking_dates' ? t(`fp.${code}`, { portal: `${dm(p.from)}–${dm(p.to)}`, ws: p.wsTo ? `${dm(p.wsFrom)}–${dm(p.wsTo)}` : t('fpl.wsDatesOpen', { from: dm(p.wsFrom), date: dm(p.wsSeen) }) }) : t(`fp.${code}`, { date: dm(p.date), wsDate: dm(p.wsDate), until: dm(p.until), ws: name(p.ws), portal: name(p.portal), n: p.n ?? '', place: p.place || '' });
        const fix = ['no_photo', 'no_description'].includes(p.code) ? ` data-vh-model="${esc(car.model)}"` : '';
        return `<span class="vh-prob vh-prob--${p.level}"${fix} title="${esc(text)}">${p.level === 'error' ? '⛔' : '⚠️'} ${esc(text)}</span>`;
      }).join('')}</span>`;
    }

    const withProblems = (cars) => cars.filter((c) => (c.problems || []).length);

    /** Кнопки над списком: добавить, вид (карточки / таблица), «только с проблемами» */
    function toolbar(cars = []) {
      const n = withProblems(cars).length;
      return `<div class="vh-toolbar">
        ${canEdit() ? `<button type="button" class="btn btn--small btn--primary" data-vh-new>＋ ${esc(t('vh.add'))}</button>` : ''}
        ${ctx.inventoryButton?.() || ''}
        <div class="chips vh-view" role="group" aria-label="${esc(t('fl.view.label'))}">
          <button type="button" class="chip" data-vh-view="cards" aria-pressed="${st.view === 'cards'}">▦ ${esc(t('fl.view.cards'))}</button>
          <button type="button" class="chip" data-vh-view="table" aria-pressed="${st.view === 'table'}">☰ ${esc(t('fl.view.table'))}</button>
        </div>
        <button type="button" class="chip vh-onlyprob" data-vh-onlyprob aria-pressed="${st.onlyProblems}">⚠️ ${esc(t('fl.onlyProblems', { n }))}</button>
        ${cars.some((c) => c.parking) ? `<button type="button" class="chip" data-vh-onlyext aria-pressed="${st.onlyExternal}">🅿 ${esc(t('pk.only', { n: cars.filter((c) => c.parking).length }))}</button>` : ''}
        ${canEdit() || parkings().length ? `<button type="button" class="btn btn--small" data-vh-parkings>🅿 ${esc(t('pk.title'))}</button>` : ''}
        ${care.chips(cars)}
        ${cars.some((c) => c.needsCheck) ? `<button type="button" class="chip vh-onlycheck" data-vh-onlycheck aria-pressed="${st.onlyCheck}">🔍 ${esc(t('ck.only', { n: cars.filter((c) => c.needsCheck).length }))}</button>` : ''}
        ${st.msg && !st.dialog ? `<span class="vh-msg vh-msg--${st.msg.kind}" role="status">${esc(st.msg.text)}</span>` : ''}
      </div>`;
    }

    const filterProblems = (cars) => {
      let list = st.onlyProblems ? withProblems(cars) : cars;
      if (st.onlyCheck) list = list.filter((c) => c.needsCheck);
      if (st.onlyExternal) list = list.filter((c) => c.parking);
      return care.filter(list);
    };
    const view = () => st.view;

    /** Откуда статус и кто его поставил: «рабочая группа · Nik · 27 Nov, 14:20», «WS (не проверено)», «проверено · Анна» */
    function sourceText(car) {
      const s = car.source || { kind: 'none' };
      const parts = [t(`src.${s.kind}`)];
      if (s.kind === 'check' && s.choice) parts[0] = `${t('src.check')} (${t(`ck.right.${s.choice}`)})`;
      if (s.by) parts.push(s.by);
      if (s.at) parts.push(ctx.dateTime(s.at));
      return parts.join(' · ');
    }

    /** Под статусом: источник; кнопка «Проверить», если портал и WS расходятся */
    function wsLine(car) {
      const check = car.needsCheck && canCheckCar(car)
        ? ` <button type="button" class="btn btn--small vh-check-btn" data-vh-check="${car.vehicleId}">🔍 ${esc(t('ck.btn'))}</button>` : '';
      return `<div class="vh-src${car.needsCheck ? ' vh-src--check' : ''}">${esc(t('src.line', { src: sourceText(car) }))}${check}${extendBtn(car)}</div>`;
    }

    /** В Автопрокате продлили — «Внести продление»: «＋ Операция → Продление» с техникой и датой из Автопроката */
    const extendable = (car) => Boolean(car.needsCheck && car.dateCheck?.kind === 'ws_longer' && car.vehicleId && ctx.canExtend());
    function extendBtn(car, cls = 'btn btn--small') {
      return extendable(car)
        ? ` <button type="button" class="${cls}" data-vh-extend="${car.vehicleId}" data-vh-extend-to="${esc(car.dateCheck.wsUntil)}">📅 ${esc(t('ck.extend'))}</button>` : '';
    }

    /** История статуса: последние отчёты группы и события портала */
    function historyBlock(car) {
      const list = car.history || [];
      if (!list.length) return '';
      return `<details class="vh-hist"><summary>${esc(t('ck.history'))}</summary><ol>${list.map((h) => {
        const kind = h.kind.startsWith('p_') ? t(`fs.kind.${h.kind.slice(2)}`) : t(`jr.kind.${h.kind}`);
        return `<li>${esc(ctx.dateTime(h.at))} · <b>${esc(kind)}</b> · ${esc(t(`src.${h.src}`))}${h.by ? ` · ${esc(h.by)}` : ''}</li>`;
      }).join('')}</ol></details>`;
    }

    /* ------------------------------------------- Сейчас и впереди, оплаты */

    const SRC_KEY = { portal: 'fpl.src.portal', group: 'fpl.src.group', ws: 'fpl.src.ws', card: 'fpl.src.card' };
    const span = (p) => (p.to ? `${dm(p.from)} → ${dm(p.to)}` : `${dm(p.from)} → ${t(p.kind === 'service' ? 'fpl.repairNoEnd' : 'fpl.noEnd')}`);
    const clientText = (c) => [c?.name, c?.phone].filter(Boolean).join(' · ');

    /**
     * Все аренды, брони и ремонт — сейчас и впереди: клиент, откуда, ошибки (пересечение дат,
     * нет клиента) и «Исправить» (бронь или аренда из портала или отчёта группы; только из WS —
     * внести в портал)
     */
    function planBlock(car) {
      const plan = car.plan || [];
      const edit = st.planEdit && st.planEdit.carId === String(car.id) ? st.planEdit : null;
      const items = plan.map((p, i) => {
        const others = (car.conflicts || []).filter((pair) => pair.includes(i)).map((pair) => plan[pair[0] === i ? pair[1] : pair[0]]);
        const client = clientText(p.client);
        const needClient = (p.kind === 'rent' || p.kind === 'reserve') && !p.client && !p.docId;
        // Править даты и клиента — владелец, админ, менеджер; только из WS — внести в портал с этими данными
        // (бронь из WS при праве на бронь вносят через «＋ Операция» — кнопка «Внести в портал» ниже)
        const fromWs = p.src === 'ws' && (p.kind === 'rent' || (p.kind === 'reserve' && !ctx.canBook?.()));
        const editable = canCheck() && (p.src === 'portal' || p.src === 'group' || fromWs) && p.kind !== 'service';
        // «Верно: Автопрокат» по датам брони — та же форма правки, даты уже из Автопроката
        const pre = edit && edit.idx === i ? edit.prefill || {} : {};
        const form = edit && edit.idx === i ? `<form class="vh-plan__form" data-vh-planform="${car.id}:${i}" novalidate>
            <label class="field"><span>${esc(t(p.kind === 'rent' ? 'fpl.rentFrom' : 'fs.from'))}</span><input class="search" type="date" name="from" value="${esc(pre.from || p.from || '')}"></label>
            <label class="field"><span>${esc(t(p.kind === 'rent' ? 'fpl.rentTo' : 'fs.to'))}</span><input class="search" type="date" name="to" value="${esc(pre.to || p.to || '')}"></label>
            ${pre.open ? `<p class="muted jr-small">${esc(t('fpl.wsDatesOpenHint', { date: dm(pre.to) }))}</p>` : ''}
            ${p.kind === 'rent' && p.src !== 'ws' ? `<label class="mk-check vh-plan__returned"><input type="checkbox" name="returned"${p.to && p.to < ctx.today() ? ' checked' : ''}> ${esc(t('fpl.returned'))}</label>` : ''}
            <label class="field"><span>${esc(t('fs.client'))}</span><input class="search" name="clientName" value="${esc(p.client?.name || '')}" autocomplete="off"></label>
            <label class="field"><span>${esc(t('fs.clientPhone'))}</span><input class="search" name="clientPhone" value="${esc(p.client?.phone || '')}" inputmode="tel" autocomplete="off"></label>
            <div class="vh-actions"><button type="submit" class="btn btn--small btn--primary">${esc(t('fs.save'))}</button>
              <button type="button" class="btn btn--small" data-vh-planclose>${esc(t('vh.cancel'))}</button></div>
            ${p.src === 'group' ? `<p class="muted jr-small">${esc(t('fpl.groupFix'))}</p>` : ''}
            ${p.src === 'ws' ? `<p class="muted jr-small">${esc(t('fpl.wsFix'))}</p>` : ''}
          </form>` : '';
        const repairWarn = (p.kind === 'service' && (p.late || !p.to)) || (p.wsDates && !p.wsDates.checked);
        return `<li class="vh-plan__item${p.conflict ? ' vh-plan__item--bad' : needClient || repairWarn ? ' vh-plan__item--warn' : ''}">
          <div><span class="dot dot--${p.kind}"></span><b>${esc(ctx.statusName(p.kind))}</b> ${esc(span(p))}${p.active ? ` <span class="pill pill--free">${esc(t('fpl.now'))}</span>` : ''}
            <span class="muted jr-small">· ${esc(t(SRC_KEY[p.src] || 'fpl.src.portal'))}${p.fixed ? ` · ${esc(t('fpl.fixed'))}` : ''}</span></div>
          ${client ? `<div>👤 ${esc(client)}</div>` : ''}
          ${others.length ? `<div class="vh-plan__err">⛔ ${esc(t(p.kind === 'service' || others.some((o) => o.kind === 'service') ? 'fpl.repairOverlap' : 'fpl.overlap', { with: others.map((o) => `${ctx.statusName(o.kind)} ${span(o)}${o.client?.name ? ` (${o.client.name})` : ''}`).join('; ') }))}</div>` : ''}
          ${p.kind === 'service' && p.late ? `<div class="vh-plan__warn">⚠️ ${esc(t('fpl.repairLate', { date: dm(p.late) }))}</div>` : ''}
          ${p.kind === 'service' && !p.to ? `<div class="vh-plan__warn">⚠️ ${esc(t('fpl.repairNoDate'))}</div>` : ''}
          ${needClient ? `<div class="vh-plan__warn">⚠️ ${esc(t(p.src === 'ws' ? 'fpl.noClientWs' : 'fpl.noClient'))}</div>` : ''}
          ${wsDatesBlock(car, p, i, editable && !form)}
          ${editable && !form ? `<button type="button" class="link jr-small" data-vh-planedit="${car.id}:${i}">✏️ ${esc(t(p.src === 'ws' ? 'fpl.toPortal' : 'fpl.edit'))}</button>` : ''}
          ${p.src === 'ws' && p.kind === 'reserve' && ctx.canBook?.() ? `<button type="button" class="link jr-small" data-vh-planws="${car.vehicleId}:${p.from}:${p.to}">＋ ${esc(t('fpl.toPortal'))}</button>` : ''}
          ${p.src === 'ws' && p.kind === 'reserve' ? ctx.wsiButton?.(car.plate, p.from) || '' : ''}
          ${form}
        </li>`;
      }).join('');
      return `<div class="vh-plan"><b>${esc(t('fpl.title'))}</b>
        ${plan.length ? `<ul class="vh-plan__list">${items}</ul>` : `<div class="muted">${esc(t('fpl.nothing'))}</div>`}
      </div>`;
    }

    /**
     * Бронь портала, у которой в Автопрокате другие даты: что там, и две кнопки — «Верно: Автопрокат» (поправить
     * даты брони в портале) и «Верно: портал» (исправить нужно в Автопрокате). Проверено — серая строка
     */
    function wsDatesBlock(car, p, i, canEditDates) {
      const w = p.wsDates;
      if (!w) return '';
      const ws = w.to ? `${dm(w.from)}–${dm(w.to)}` : t('fpl.wsDatesOpen', { from: dm(w.from), date: dm(w.seen) });
      if (w.checked) return `<div class="muted jr-small">✓ ${esc(t('fpl.wsDatesChecked', { ws, who: w.checked.by || '' }))}</div>`;
      const btns = canCheck() ? `<div class="vh-plan__btns">
          ${canEditDates ? `<button type="button" class="btn btn--small" data-vh-wsright="${car.id}:${i}">${esc(t('fpl.wsRight'))}</button>` : ''}
          <button type="button" class="btn btn--small" data-vh-bookok="${esc(w.sig)}" data-vh-car="${car.vehicleId}">${esc(t('fpl.portalRight'))}</button>
        </div>` : '';
      return `<div class="vh-plan__warn">⚠️ ${esc(t('fpl.wsDates', { portal: `${dm(p.from)}–${dm(p.to)}`, ws }))}</div>${btns}`;
    }

    /** История оплат по технике — раскрывается, грузится при первом открытии */
    const pays = new Map();
    function paymentsBlock(car) {
      if (!car.vehicleId || !ctx.canPayments?.()) return '';
      const p = pays.get(car.vehicleId);
      return `<details class="vh-hist vh-pay" data-vh-pay="${car.vehicleId}"${p?.open ? ' open' : ''}>
        <summary>💰 ${esc(t('fpl.payTitle'))}</summary><div data-vh-paylist>${payList(car.vehicleId)}</div></details>`;
    }
    // Те же деньги записаны ещё раз — кем и что посчитано
    const TWIN_NOTE = { returned: 'fpl.twinOut', issue: 'fpl.twinIssue' };
    const PAY_KIND = { booking: 'fpl.pk.booking', booking_refund: 'fpl.pk.booking_refund', issue: 'fpl.pk.issue', extension: 'fpl.pk.extension', income: 'fpl.pk.income',
      deposit_refund: 'fpl.pk.deposit_refund', return_extra: 'fpl.pk.return_extra', expense: 'fpl.pk.expense', payment: 'fpl.pk.payment', return: 'fpl.pk.return', changed: 'fpl.pk.changed' };
    function payList(id) {
      const p = pays.get(id);
      if (!p?.data) return p?.failed ? `<p class="muted">${esc(t('app.loadFailed'))}</p>` : `<p class="muted">${esc(t('app.loading'))}</p>`;
      const d = p.data;
      if (!d.items.length) return `<p class="muted">${esc(t('fpl.payNone'))}</p>`;
      return `<p class="muted jr-small">${esc(t('fpl.paySum', { in: ctx.money(d.in), out: ctx.money(-d.out) }))}</p>
        <ol class="vh-paylist">${d.items.map((x) => `<li><span class="${x.thb < 0 ? 'vh-pay--out' : 'vh-pay--in'}">${x.thb < 0 ? '−' : '+'}${esc(ctx.money(Math.abs(x.thb)))}</span>
          <b>${esc(t(PAY_KIND[x.kind] || 'fpl.pk.payment'))}${x.category === 'deposit' ? ` · ${esc(t('fpl.deposit'))}` : ''}</b>
          <span class="muted jr-small">${esc(ctx.dateTime(x.at))} · ${esc(t(x.src === 'group' ? 'fpl.src.group' : x.src === 'expense' ? 'fpl.src.expense' : 'fpl.src.portal'))}${x.who ? ` · ${esc(x.who)}` : ''}${x.method ? ` · ${esc(t(`op.pay.${x.method}`))}` : ''}${x.note ? ` · ${esc(x.note)}` : ''}${x.twin ? ` · ✓ ${esc(t(TWIN_NOTE[x.twin.part] || 'fpl.twin'))}` : ''}</span></li>`).join('')}</ol>`;
    }
    async function loadPays(box) {
      const id = Number(box.dataset.vhPay);
      const p = pays.get(id) || {};
      p.open = box.open;
      pays.set(id, p);
      if (!box.open || p.data) return;
      try { p.data = await api(`/fleet/payments?vehicleId=${id}`); p.failed = false; } catch { p.failed = true; }
      for (const list of document.querySelectorAll(`[data-vh-pay="${id}"] [data-vh-paylist]`)) list.innerHTML = payList(id);
    }
    document.addEventListener('toggle', (event) => {
      const box = event.target.closest?.('[data-vh-pay]');
      if (box) loadPays(box);
    }, true);

    /**
     * «💎 Рыночная оценка» — владельцу и админу: оценка Счетовода ④ по объявлениям раз в полгода или своя оценка.
     * Список по всему парку грузится один раз (5 минут хватает), строка заполняется после загрузки
     */
    const values = { data: null, at: 0, pending: null, failed: false };
    function valueBlock(car) {
      if (!ctx.isBoss?.() || !car.plate) return '';
      if (!values.data || Date.now() - values.at > 300000) loadValues();
      return `<div class="vh-value jr-small" data-vh-value="${esc(car.plate)}">${valueLine(car.plate)}</div>`;
    }
    const plateKey = (p) => String(p || '').toLowerCase().replace(/[^0-9a-zа-яก-๙]/gi, '');
    function valueLine(plate) {
      if (!values.data) return values.failed ? '' : `<span class="muted">💎 ${esc(t('app.loading'))}</span>`;
      const v = values.data.list.find((x) => plateKey(x.plate) === plateKey(plate));
      if (!v) return '';
      const rate = Number(values.data.usd) || 0;
      const usd = (n) => (rate ? ` (≈ ${ctx.money(Math.round(n / rate)).replace('฿', '$')})` : '');
      if (!v.thb) return `<span class="muted">💎 ${esc(t('vv.none'))}</span>`;
      if (v.src === 'own') return `💎 ${esc(t('vv.own'))} <b>${esc(ctx.money(v.thb))}</b>${esc(usd(v.thb))}${v.note ? ` · <span class="muted">${esc(v.note)}</span>` : ''}`;
      const month = v.month ? `${v.month.slice(5, 7)}.${v.month.slice(0, 4)}` : '';
      const links = (v.links || []).slice(0, 4).map((u, i) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${i + 1}</a>`).join(' ');
      return `💎 ${esc(t('vv.market'))} <b>~${esc(ctx.money(v.thb))}</b>${esc(usd(v.thb))}${month ? `, ${esc(month)}` : ''}${v.n ? `, ${esc(t('vv.listings', { n: v.n }))}` : ''}${v.approx ? ` · <span class="muted">${esc(t('vv.approx'))}</span>` : ''}${links ? ` · <span class="muted">${esc(t('vv.links'))}</span> ${links}` : ''}`;
    }
    function loadValues() {
      if (values.pending) return;
      values.pending = api('/finance/values')
        .then((d) => { values.data = d; values.at = Date.now(); values.failed = false; })
        .catch(() => { values.failed = true; values.at = Date.now(); })
        .finally(() => {
          values.pending = null;
          for (const el of document.querySelectorAll('[data-vh-value]')) el.innerHTML = valueLine(el.dataset.vhValue);
        });
    }

    /** Архив фото техники (служебный, не сайт): выдачи, возвраты, замены, ремонт, чеки — по действиям */
    const media = new Map();
    function mediaBlock(car) {
      if (!car.vehicleId || !car.media) return '';
      return `<details class="vh-hist vh-media" data-vh-media="${car.vehicleId}"${media.get(car.vehicleId)?.open ? ' open' : ''}>
        <summary>📷 ${esc(t('vm.title', { n: car.media }))}</summary>
        <div data-vh-medialist>${mediaList(car.vehicleId)}</div></details>`;
    }
    function mediaList(id) {
      const m = media.get(id);
      if (!m?.groups) return `<p class="muted jr-small">${esc(t('app.loading'))}</p>`;
      if (!m.groups.length) return `<p class="muted jr-small">${esc(t('vm.empty'))}</p>`;
      return m.groups.map((g) => `<div class="vm-group">
        <div class="jr-small"><b>${esc(t(`vm.kind.${g.kind}`))}</b>${g.ref ? ` · ${esc(g.ref)}` : ''} · <span class="muted">${esc(ctx.dateTime(g.at))}${g.by ? ` · ${esc(g.by)}` : ''}</span></div>
        <div class="dc-thumbs vm-thumbs" data-zoom-group>${g.photos.map((p) => `<figure class="dc-thumb"><img src="/api/staff/fleet/media/file?id=${p.id}" alt="" loading="lazy" data-zoom></figure>`).join('')}</div>
      </div>`).join('');
    }
    async function loadMedia(box) {
      const id = Number(box.dataset.vhMedia);
      const m = media.get(id) || {};
      m.open = box.open;
      media.set(id, m);
      if (!box.open || m.groups) return;
      try {
        m.groups = (await api(`/fleet/media?vehicleId=${id}`)).groups;
      } catch {
        m.groups = [];
      }
      // Пока грузили, карточку могли перерисовать — пишем в ту, что сейчас на экране
      for (const list of document.querySelectorAll(`[data-vh-media="${id}"] [data-vh-medialist]`)) list.innerHTML = mediaList(id);
    }
    // Раскрыли архив — подгружаем фото (toggle не всплывает — ловим на погружении)
    document.addEventListener('toggle', (event) => {
      const box = event.target.closest?.('[data-vh-media]');
      if (box) loadMedia(box);
    }, true);

    /** Последнее событие по технике: «Выдача · 12 Nov, 12:44 · группа» */
    function lastLine(car) {
      const l = car.last;
      if (!l) return '';
      const kind = l.kind.startsWith('p_') ? t(`fs.kind.${l.kind.slice(2)}`) : t(`jr.kind.${l.kind}`);
      return `<div class="muted jr-small">${esc(t('fs.last', { what: kind, at: ctx.dateTime(l.at), src: t(`fs.src.${l.src}`) }))}${l.by ? ` · ${esc(l.by)}` : ''}</div>`;
    }

    /** Арендатор текущей аренды или брони: имя, телефон, договор, карточка клиента */
    function renterHtml(car, short = false) {
      const r = car.renter;
      if (!r) return '';
      const who = [r.name, r.phone].filter(Boolean).join(' · ') || t('fl.renterUnknown');
      const doc = r.contract && ctx.canDocs() ? ` <button type="button" class="link jr-small" data-vh-doc="${r.contract.id}">📄 ${esc(r.contract.number)}</button>` : '';
      const crm = r.clientId && ctx.canCrm() ? ` <button type="button" class="link jr-small" data-vh-client="${r.clientId}">${esc(t('fl.clientCard'))}</button>` : '';
      if (short) return `<span class="vh-renter">${esc(who)}</span>${doc}`;
      return `<div class="vh-renter-line">👤 ${esc(t(r.kind === 'reserve' ? 'fl.bookedBy' : 'fl.rentedBy'))}: <b>${esc(who)}</b>${doc}${crm}</div>`;
    }
    const showRenterCol = () => !['free', 'service'].includes(ctx.statusFilter());

    function statusText(car) {
      if (car.status === 'rent' && car.overdue) return t('fl.rentOverdue', { date: dm(car.until) });
      if (car.status === 'rent' && car.until) return `${ctx.statusName('rent')} ${t('fl.until', { date: dm(car.until) })}`;
      return ctx.statusName(car.status);
    }

    /** Красный ⚠ в строке техники: есть ошибка (● — как в ⚠ в шапке); число — сколько */
    function rowAlert(car) {
      const n = ctx.alertsFor ? ctx.alertsFor(car.plate) : 0;
      if (!n) return '';
      const label = t('al.rowErrors', { n });
      return `<span class="vh-alert" role="img" title="${esc(label)}" aria-label="${esc(label)}">⚠${n > 1 ? n : ''}</span>`;
    }

    function renderTable(cars) {
      const tariff = (car) => fleet().tariffs?.[car.id]?.tiers?.find(Boolean);
      const rows = cars.map((car) => {
        const v = car.vehicleId ? byId(car.vehicleId) : null;
        const service = v ? [v.nextServiceDate && dm(v.nextServiceDate), v.nextServiceKm && `${num(v.nextServiceKm)} ${t('vh.km')}`].filter(Boolean).join(' · ') : '';
        return `<tr class="vh-tr${(car.problems || []).some((p) => p.level === 'error') ? ' vh-tr--error' : (car.problems || []).length ? ' vh-tr--warn' : ''}">
          <td class="vh-col-p">${rowAlert(car)}<b class="car__plate">${esc(car.plate || '—')}</b>${car.vehicleId ? wasLine(car.vehicleId) : ''}${car.parking ? `<div class="jr-small" title="${esc(t('pk.line', { name: car.parking.name }))}">🅿 ${esc(car.parking.name)}</div>` : ''}${(car.parts || []).length ? `<div class="jr-small vh-parts-t" title="${esc((car.parts || []).map((o) => o.title).join('; '))}">🛒 ${esc(t('vh.parts.short'))}</div>` : ''}</td>
          <td><b>${esc(car.model || car.wsModel || '—')}</b><div class="muted jr-small"><span class="vh-plate-m">${rowAlert(car)}</span><span class="car__plate vh-plate-m">${esc(car.plate || '—')}</span>${TYPE_ICON[car.type] || ''} ${esc(v ? `${v.brand} ${v.model}`.trim() : car.wsModel || '')}</div></td>
          <td><span class="pill pill--${car.status}">${esc(statusText(car))}</span><div class="muted jr-small vh-src-t">${esc(sourceText(car))}</div>
            ${car.needsCheck && canCheckCar(car) ? `<button type="button" class="btn btn--small vh-check-btn" data-vh-check="${car.vehicleId}">🔍 ${esc(t('ck.btn'))}</button>` : ''}${extendBtn(car, 'btn btn--small vh-ext-btn')}</td>
          ${showRenterCol() ? `<td class="vh-renter-td">${renterHtml(car, true)}</td>` : ''}
          <td class="vh-col-x">${car.ws ? (car.ws.status === car.status ? '<span class="vh-ok">✓</span>' : `<span class="warn">⚠️ ${esc(ctx.statusName(car.ws.status))}</span>`) : fleet().ws?.enabled ? '<span class="warn">—</span>' : ''}</td>
          <td class="num vh-col-x">${tariff(car) ? esc(ctx.money(tariff(car))) : '—'}</td>
          <td class="num vh-col-x">${v?.mileage !== null && v?.mileage !== undefined ? esc(num(v.mileage)) : ''}</td>
          <td class="vh-col-x">${esc(service)}</td>
          ${showInvestorCol() ? `<td class="vh-col-x vh-inv-td">${v && investorName(v) ? `📈 ${esc(investorName(v))}` : `<span class="muted">${esc(t('vh.invNone'))}</span>`}</td>` : ''}
          <td>${problemBadges(car, true)}</td>
          <td><div class="vh-td-actions">
            ${fleet().tariffs?.[car.id]?.tiers ? `<button type="button" class="icon-btn icon-btn--plain" data-car-calc="${car.id}" title="${esc(t('pr.calcOpen'))}" aria-label="${esc(t('pr.calcOpen'))}">🧮</button>` : ''}
            ${ctx.canSetStatus() && car.vehicleId ? `<button type="button" class="icon-btn icon-btn--plain" data-vh-status="${car.vehicleId}" title="${esc(t('fs.change'))}" aria-label="${esc(t('fs.change'))}">🔄</button>` : ''}
            ${ctx.canDocsEdit() && car.vehicleId ? `<button type="button" class="icon-btn icon-btn--plain" data-vh-newdoc="${car.id}" title="${esc(t('fl.newContract'))}" aria-label="${esc(t('fl.newContract'))}">📄</button>` : ''}
            ${canEdit() && car.vehicleId ? `<button type="button" class="icon-btn icon-btn--plain" data-vh-edit="${car.vehicleId}" title="${esc(t('vh.edit'))}" aria-label="${esc(t('vh.edit'))}">✏️</button>` : ''}
            ${car.model && ctx.canEditModel() ? `<button type="button" class="icon-btn icon-btn--plain" data-vh-model="${esc(car.model)}" title="${esc(t('vh.photoDesc'))}" aria-label="${esc(t('vh.photoDesc'))}">🖼</button>` : ''}
            ${canEdit() && car.vehicleId ? `<button type="button" class="icon-btn icon-btn--plain" data-vh-archive="${car.vehicleId}" title="${esc(t('vh.toArchive'))}" aria-label="${esc(t('vh.toArchive'))}">🗄</button>` : ''}
          </div></td>
        </tr>`;
      }).join('');
      return `<div class="vh-table-wrap"><table class="vh-table">
        <thead><tr><th class="vh-col-p">${esc(t('fl.th.plate'))}</th><th>${esc(t('fl.th.model'))}</th><th>${esc(t('fl.th.status'))}</th>${showRenterCol() ? `<th>${esc(t('fl.th.renter'))}</th>` : ''}<th class="vh-col-x">WS</th>
          <th class="num vh-col-x">${esc(t('fl.th.price'))}</th><th class="num vh-col-x">${esc(t('fl.th.mileage'))}</th><th class="vh-col-x">${esc(t('fl.th.service'))}</th>${showInvestorCol() ? `<th class="vh-col-x">${esc(t('vh.f.investor'))}</th>` : ''}<th>${esc(t('fl.th.problems'))}</th><th></th></tr></thead>
        <tbody>${rows}</tbody></table></div>`;
    }

    /**
     * Подписи столбцов всегда видны: закреплены под верхней панелью и строкой поиска с фильтрами
     * (их высота разная на телефоне и компьютере — считаем после отрисовки). Если таблица шире
     * экрана, она прокручивается вбок внутри себя, а подписи закреплены в ней.
     */
    function afterRender() {
      const wrap = document.querySelector('.vh-table-wrap');
      if (!wrap) return;
      const bar = document.querySelector('#view .toolbar');
      const top = (parseFloat(bar ? getComputedStyle(bar).top : '') || 60) + (bar ? bar.offsetHeight : 0);
      wrap.style.setProperty('--vh-head-top', `${top}px`);
      const table = wrap.querySelector('table');
      wrap.classList.toggle('vh-table-wrap--scroll', table.scrollWidth > wrap.clientWidth + 1);
    }
    let fitTimer = null;
    window.addEventListener('resize', () => { clearTimeout(fitTimer); fitTimer = setTimeout(afterRender, 100); });

    /* ------------------------------------------------- Проверка расхождения */

    function checkForm(d) {
      const car = d.car;
      // Расходится дата возврата: у каждой стороны — «аренда до ДД.ММ»
      const dc = car.dateCheck;
      const portalTxt = car.source?.kind === 'ws' ? t('ck.portalNone') : `${ctx.statusName(car.portalStatus)}`;
      const wsTxt = `${ctx.statusName(car.wsStatus)}${dc ? ` ${t('ck.until', { date: dm(dc.wsUntil) })}` : ''}`;
      return `
        <form class="sheet__body vh-form" data-vh-check-form novalidate>
          <div class="sheet__head">
            <div><div class="muted">${esc(t('ck.title'))}</div><h2>${esc(`${car.model || car.wsModel} · ${car.plate}`)}</h2></div>
            <button type="button" class="icon-btn icon-btn--plain" data-vh-close aria-label="${esc(t('vh.close'))}">×</button>
          </div>
          <dl class="vh-dl">
            <dt>${esc(t('ck.portalSide'))}</dt><dd><b>${esc(portalTxt)}${dc ? ` ${esc(t('ck.until', { date: dm(dc.portalUntil) }))}` : ''}</b>${car.last ? ` · ${esc(t(`src.${car.last.src}`))}${car.last.by ? ` · ${esc(car.last.by)}` : ''} · ${esc(ctx.dateTime(car.last.at))}` : ''}</dd>
            <dt>${esc(t('ck.wsSide'))}</dt><dd><b>${esc(wsTxt)}</b></dd>
          </dl>
          ${dc?.kind === 'ws_longer' ? `<p class="vh-ck-ext">${esc(t('ck.extTip', { date: dm(dc.wsUntil) }))}${extendBtn(car, 'btn btn--small btn--primary')}</p>` : ''}
          ${historyBlock(car)}
          <label class="field"><span>${esc(t('ck.note'))}</span><input class="search" name="note" maxlength="300" placeholder="${esc(t('ck.notePh'))}"></label>
          <p class="muted jr-small">${esc(t('ck.tip'))}</p>
          <div data-vh-dmsg></div>
          <div class="vh-actions vh-check-actions">
            <button type="submit" class="btn btn--primary" name="choice" value="portal">✓ ${esc(t('ck.portal', { status: dc ? `${portalTxt} ${t('ck.until', { date: dm(dc.portalUntil) })}` : portalTxt }))}</button>
            <button type="submit" class="btn btn--primary" name="choice" value="ws">✓ ${esc(t('ck.ws', { status: wsTxt }))}</button>
            ${ctx.canSetStatus() ? `<button type="button" class="btn" data-vh-status="${car.vehicleId}">${esc(t('ck.other'))}</button>` : ''}
          </div>
        </form>`;
    }

    /** «Верно: портал» по датам брони — даты в Автопрокате исправят там */
    async function bookingOk(vehicleId, sig, btn) {
      btn.disabled = true;
      try {
        await api('/fleet/booking-check', { body: { vehicleId, sig } });
        st.msg = { kind: 'ok', text: t('fpl.portalRightSaved') };
        await ctx.reload();
      } catch (err) {
        btn.disabled = false;
        st.msg = { kind: 'error', text: t(err.code === 'nothing_to_check' ? 'ck.already' : 'vh.err.failed') };
        ctx.rerender();
      }
    }

    async function saveCheck(form, choice) {
      const d = st.dialog;
      const note = new FormData(form).get('note') || '';
      st.saving = true;
      st.msg = null;
      refreshDialogMsg();
      try {
        await api('/fleet/check', { body: { vehicleId: d.car.vehicleId, choice, note } });
        st.saving = false;
        closeDialog();
        st.msg = { kind: 'ok', text: t('ck.saved', { plate: d.car.plate }) };
        await ctx.reload();
      } catch (err) {
        st.saving = false;
        st.msg = { kind: 'error', text: t(err.code === 'nothing_to_check' ? 'ck.already' : 'vh.err.failed') };
        refreshDialogMsg();
      }
    }

    /* ------------------------------------------------------ Смена статуса */

    function statusForm(d) {
      const v = d.vehicle;
      const k = d.kind || 'rent';
      const p = d.prefill || {};
      const val = (x) => (x ? ` value="${esc(x)}"` : '');
      // Выдали раньше, вносят сейчас — «Когда фактически выдали» (пусто — сейчас; любая прошлая дата, время Бангкока)
      const nowLocal = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 16);
      const dates = k === 'rent'
        ? `<label class="field"><span>${esc(t('fs.until'))}</span><input class="search" type="date" name="to" min="${ctx.today()}"${val(p.to)}></label>
           <label class="field"><span>${esc(t('fs.issuedAt'))}</span><input class="search" type="datetime-local" name="issuedAt" max="${nowLocal}"${val(p.issuedAt)}></label>
           <p class="muted jr-small vh-wide">${esc(t('fs.issuedAtTip'))}</p>`
        : k === 'reserve'
          ? `<label class="field"><span>${esc(t('fs.from'))}</span><input class="search" type="date" name="from" min="${ctx.today()}"${val(p.from)}></label>
             <label class="field"><span>${esc(t('fs.to'))}</span><input class="search" type="date" name="to" min="${ctx.today()}"${val(p.to)}></label>`
          // Ремонт — обязательно до какого дня: после него сайт и боты снова предлагают технику
          : k === 'service'
            ? `<label class="field"><span>${esc(t('fs.repairUntil'))} *</span><input class="search" type="date" name="to" min="${ctx.today()}" required${val(p.to || (v.repairUntil && v.repairUntil >= ctx.today() ? v.repairUntil : ''))}></label>
               <p class="muted jr-small vh-wide">${esc(t('fs.repairUntilTip'))}</p>` : '';
      // Кто берёт технику — для выдачи и брони (виден в «Парке», уходит в отчёт группы строкой Contact)
      const client = k === 'rent' || k === 'reserve' ? `
            ${ctx.pick ? `<div class="vh-wide">${ctx.pick.clientBox('vh-client', t('pick.client'))}</div>` : ''}
            <label class="field"><span>${esc(t('fs.client'))}</span><input class="search" name="clientName" maxlength="100" autocomplete="off"${val(p.clientName)}></label>
            <label class="field"><span>${esc(t('fs.clientPhone'))}</span><input class="search" name="clientPhone" inputmode="tel" maxlength="40" placeholder="+66 81 234 5678"${val(p.clientPhone)}></label>` : '';
      // Выдача и возврат — полной формой (топливо, пробег, деньги, фото; в группу — отчёт как у людей).
      // Это окно — для исправлений: где статус «выдаёт» или «возвращает» без формы, нужна причина
      const car = (fleet().cars || []).find((c) => c.vehicleId === v.id);
      const cur = car?.portalStatus || car?.status || null;
      const route = statusRoute(k, car, cur);
      const needReason = reasonNeeded(k, cur);
      const reason = `<label class="field vh-wide"><span>${esc(t('fs.reason'))}${needReason ? ' *' : ''}</span><input class="search" name="reason" maxlength="200"${needReason ? ' required' : ''} placeholder="${esc(t(needReason ? 'fs.reasonPh' : 'fs.reasonOpt'))}"${val(p.reason)}></label>`;
      const tip = !fleet().eventsToGroup ? 'fs.tipNoGroup' : needReason ? 'fs.tipFix' : k === 'service' ? 'fs.tipService' : 'fs.tipGroup';
      return `
        <form class="sheet__body vh-form" data-vh-status-form novalidate>
          <div class="sheet__head">
            <div><div class="muted">${esc(t('fs.title'))}</div><h2>${esc(`${nameOf(v)} · ${v.plate}`)}</h2></div>
            <button type="button" class="icon-btn icon-btn--plain" data-vh-close aria-label="${esc(t('vh.close'))}">×</button>
          </div>
          <div class="chips vh-kinds" role="group" aria-label="${esc(t('fs.title'))}">
            ${STATUS_KINDS.map((x) => `<button type="button" class="chip" data-vh-kind="${x}" aria-pressed="${x === k}"><span class="dot dot--${x}"></span>${esc(t(`fs.kind.${x}`))}</button>`).join('')}
          </div>
          ${route}
          <div class="vh-grid">${dates}${client}
            ${reason}
            <label class="field vh-wide"><span>${esc(t('fs.note'))}</span><input class="search" name="note" maxlength="300" placeholder="${esc(t('fs.notePh'))}"${val(p.note)}></label>
          </div>
          <p class="muted jr-small">${esc(t(tip))}</p>
          <div data-vh-dmsg></div>
          <div class="vh-actions">
            <button type="submit" class="btn ${route ? '' : 'btn--primary'}">${esc(t(route ? 'fs.saveFix' : 'fs.save'))}</button>
            <button type="button" class="btn" data-vh-close>${esc(t('vh.cancel'))}</button>
          </div>
        </form>`;
    }

    /** Причина обязательна: «Свободна» у машины в аренде или брони, «Аренда» и «Бронь» без формы (как на сервере) */
    const reasonNeeded = (k, cur) => k === 'rent' || k === 'reserve' || (k === 'free' && (cur === 'rent' || cur === 'reserve'));

    /**
     * Б1: «Свободна» у машины в аренде — сначала «↩ Оформить возврат» (полная форма), «Аренда» у свободной —
     * «📄 Оформить выдачу» (договор). Короткое окно ниже остаётся для исправлений с причиной.
     */
    function statusRoute(k, car, cur) {
      if (!car) return '';
      // Клиент и контакт — строкой или { name, phone } («@ник» из отчёта группы)
      const word = (x) => (x && typeof x === 'object' ? x.name || x.phone || '' : x || '');
      const who = word(car.holder?.client) || word(car.holder?.contact);
      if (k === 'free' && cur === 'rent' && ctx.canReturn?.()) {
        return `<div class="vh-route">
          <p>${esc(t('fs.b1.rented', { who: who || '—', date: car.until ? dm(car.until) : '—' }))}</p>
          <button type="button" class="btn btn--primary" data-vh-toreturn="${car.vehicleId}">↩ ${esc(t('fs.b1.return'))}</button>
          <p class="muted jr-small">${esc(t('fs.b1.fixTip'))}</p>
        </div>`;
      }
      if (k === 'rent' && cur !== 'rent' && ctx.canIssue?.()) {
        return `<div class="vh-route">
          <p>${esc(t(cur === 'reserve' ? 'fs.b1.booked' : 'fs.b1.free', { who: who || '—' }))}</p>
          <button type="button" class="btn btn--primary" data-vh-toissue="${esc(car.id)}">📄 ${esc(t('fs.b1.issue'))}</button>
          <p class="muted jr-small">${esc(t('fs.b1.fixTip'))}</p>
        </div>`;
      }
      return '';
    }

    async function saveStatus(form) {
      const data = Object.fromEntries(new FormData(form));
      const d = st.dialog;
      data.reason = String(data.reason || '').trim();
      // Исправление без причины не сохраняем — в группе иначе подумают, что машину выдали или вернули
      if (!data.reason && form.querySelector('[name="reason"][required]')) {
        st.msg = { kind: 'error', text: t('fs.err.reason') };
        refreshDialogMsg();
        form.querySelector('[name="reason"]')?.focus();
        return;
      }
      // Время выдачи — по Бангкоку; пусто — сейчас
      if (data.issuedAt) data.issuedAt = `${String(data.issuedAt).slice(0, 16)}:00+07:00`;
      else delete data.issuedAt;
      st.saving = true;
      st.msg = null;
      refreshDialogMsg();
      try {
        const r = await api('/fleet/status', { body: { vehicleId: d.vehicle.id, kind: d.kind, ...data, docId: d.prefill?.docId || null } });
        st.saving = false;
        closeDialog();
        // kind — что выбрали в окне (Аналитик записывает это как ответ)
        d.onSaved?.({ ...r, kind: d.kind });
        st.msg = { kind: r.wa === 'failed' ? 'error' : 'ok', text: `${t('fs.saved', { plate: d.vehicle.plate })} ${t(`fs.wa.${r.wa}`)}` };
        await ctx.reload();
      } catch (err) {
        st.saving = false;
        st.msg = { kind: 'error', text: t({ date_required: 'fs.err.dates', date_past: 'fs.err.past', date_order: 'fs.err.order', repair_until_required: 'fs.err.repairUntil', repair_until_past: 'fs.err.repairPast', bad_issued_at: 'fs.err.issuedAt', reason_required: 'fs.err.reason' }[err.code] || 'vh.err.failed') };
        refreshDialogMsg();
      }
    }

    /* ------------------------------------------------------- Действия */

    const ERR = {
      plate_required: 'vh.err.plate', type_required: 'vh.err.type', model_required: 'vh.err.model', plate_taken: 'vh.err.taken',
      bad_number: 'vh.err.number', bad_date: 'vh.err.date', repair_until_required: 'fs.err.repairUntil', invalid_price: 'vh.err.price', invalid_date: 'vh.err.date', bad_percent: 'vh.err.percent', bad_parking: 'pk.err.parking',
      plate_change: 'vh.err.plateChange', plate_was_other: 'vh.err.plateWasOther'
    };
    const errText = (err) => t(ERR[err.code] || 'vh.err.failed');

    async function saveVehicle(form) {
      const data = Object.fromEntries(new FormData(form));
      if (st.dialog?.vehicle?.id) data.id = st.dialog.vehicle.id;
      st.saving = true;
      st.msg = null;
      refreshDialogMsg();
      try {
        await api('/fleet/vehicle', { body: data });
        st.saving = false;
        closeDialog();
        st.msg = { kind: 'ok', text: t('vh.saved', { plate: data.plate }) };
        await ctx.reload();
      } catch (err) {
        st.saving = false;
        st.msg = { kind: 'error', text: errText(err) };
        refreshDialogMsg();
      }
    }

    async function saveArchive(form) {
      const data = Object.fromEntries(new FormData(form));
      const d = st.dialog;
      st.saving = true;
      refreshDialogMsg();
      try {
        await api('/fleet/sold', { body: { plate: d.plate, model: d.name, reason: data.reason, date: data.date, price: data.reason === 'sold' ? data.price : '', note: data.note } });
        st.saving = false;
        closeDialog();
        st.archiveMsg = { kind: 'ok', text: t('vh.archived', { plate: d.plate }) };
        st.archiveOpen = true;
        await ctx.reload();
      } catch (err) {
        st.saving = false;
        st.msg = { kind: 'error', text: errText(err) };
        refreshDialogMsg();
      }
    }

    async function restore(plate) {
      if (!window.confirm(t('vh.restoreConfirm', { plate }))) return;
      try {
        await api('/fleet/sold', { body: { plate, restore: true } });
        st.archiveMsg = { kind: 'ok', text: t('vh.restored', { plate }) };
      } catch {
        st.archiveMsg = { kind: 'error', text: t('vh.err.failed') };
      }
      await ctx.reload();
    }

    async function remove(id) {
      const v = byId(id);
      if (!v || !window.confirm(t('vh.deleteConfirm', { plate: v.plate || nameOf(v) }))) return;
      try {
        await api('/fleet/vehicle/delete', { body: { id } });
        closeDialog();
        st.msg = { kind: 'ok', text: t('vh.deleted', { plate: v.plate }) };
        await ctx.reload();
      } catch (err) {
        st.msg = { kind: 'error', text: errText(err) };
        refreshDialogMsg();
      }
    }

    /** Новая карточка из машины WS: госномер и модель из Автопроката */
    function fromWs(carId) {
      const car = (fleet().cars || []).find((c) => String(c.id) === String(carId));
      if (!car) return {};
      const name = String(car.wsModel || '').replace(/\s*\(\d+\)\s*$/, '').trim();
      const [brand, ...rest] = name.split(/\s+/);
      return { plate: car.plate, brand: brand || '', model: rest.join(' '), clientModel: name, type: car.type || '' };
    }

    /* ------------------------------------------------------- События */

    function onClick(event) {
      if (care.onClick(event)) return true;
      const rep = event.target.closest('[data-vh-report]');
      if (rep) { ctx.openReport?.(rep.dataset.vhReport); return true; }
      const partsNew = event.target.closest('[data-vh-parts]');
      if (partsNew) { ctx.openParts?.(partsNew.dataset.vhParts); return true; }
      const partsOpen = event.target.closest('[data-vh-parts-open]');
      if (partsOpen) { ctx.openPartsCard?.(Number(partsOpen.dataset.vhPartsOpen)); return true; }
      const el = event.target.closest('[data-vh-new], [data-vh-edit], [data-vh-add-ws], [data-vh-archive], [data-vh-archive-edit], [data-vh-restore], [data-vh-delete], [data-vh-close], [data-vh-archive-box] > summary, [data-vh-view], [data-vh-onlyprob], [data-vh-onlycheck], [data-vh-check], [data-vh-extend], [data-vh-status], [data-vh-kind], [data-vh-toreturn], [data-vh-toissue], [data-vh-model], [data-vh-doc], [data-vh-client], [data-vh-newdoc], [data-vh-planedit], [data-vh-planclose], [data-vh-planws], [data-vh-wsright], [data-vh-bookok], [data-vh-parkings], [data-vh-onlyext], [data-vh-pk-edit], [data-vh-pk-archive], [data-vh-pk-restore], [data-vh-pk-pick], [data-vh-pk-new], [data-vh-plate]');
      if (!el) return false;
      const d = el.dataset;
      if (el.matches('summary')) { st.archiveOpen = !el.parentElement.open; return false; }
      if (d.vhPlanedit) { const [carId, idx] = d.vhPlanedit.split(':'); st.planEdit = { carId, idx: Number(idx) }; ctx.rerender(); return true; }
      if ('vhPlanclose' in d) { st.planEdit = null; ctx.rerender(); return true; }
      if (d.vhWsright) {
        // «Верно: Автопрокат»: форма правки брони с датами из Автопроката (бронь там идёт дальше окна — до последнего видимого дня)
        const [carId, idx] = d.vhWsright.split(':');
        const p = (fleet().cars || []).find((c) => String(c.id) === carId)?.plan?.[Number(idx)];
        const w = p?.wsDates;
        st.planEdit = { carId, idx: Number(idx), prefill: w ? { from: w.from, to: w.to || w.seen, open: !w.to } : null };
        ctx.rerender();
        return true;
      }
      if (d.vhBookok) { bookingOk(Number(d.vhCar), d.vhBookok, el); return true; }
      if (d.vhPlanws) { const [vid, from, to] = d.vhPlanws.split(':'); ctx.openBooking({ vehicleId: Number(vid), bookFrom: from, bookTo: to }); return true; }
      if (d.vhView) {
        st.view = d.vhView;
        try { localStorage.setItem(VIEW_KEY, st.view); } catch { /* приватный режим */ }
        ctx.rerender();
        return true;
      }
      if ('vhOnlyprob' in d) { st.onlyProblems = !st.onlyProblems; ctx.rerender(); return true; }
      if ('vhOnlyext' in d) { st.onlyExternal = !st.onlyExternal; ctx.rerender(); return true; }
      if ('vhParkings' in d) { st.msg = null; openParkings(); return true; }
      if (d.vhPlate) { const v = byId(d.vhPlate); if (v) openDialog({ type: 'plate', vehicle: v }); return true; }
      if (d.vhPkPick) { openDialog({ type: 'pkpick', vehicleId: Number(d.vhPkPick) }); return true; }
      if (d.vhPkNew) { openDialog({ type: 'parking', parking: null, back: Number(d.vhPkNew) }); return true; }
      if (d.vhPkEdit) {
        const list = st.dialog?.list || parkings();
        openDialog({ type: 'parking', parking: d.vhPkEdit === 'new' ? null : list.find((p) => p.id === Number(d.vhPkEdit)) || parkingById(d.vhPkEdit) });
        return true;
      }
      if (d.vhPkArchive) { if (window.confirm(t('pk.archiveAsk'))) archiveParkingItem(d.vhPkArchive, true); return true; }
      if (d.vhPkRestore) { archiveParkingItem(d.vhPkRestore, false); return true; }
      if ('vhOnlycheck' in d) { st.onlyCheck = !st.onlyCheck; ctx.rerender(); return true; }
      if (d.vhExtend) {
        // Окно проверки (если открыто) закрываем — дальше «＋ Операция → Продление»
        if (st.dialog) closeDialog();
        ctx.openExtend(Number(d.vhExtend), d.vhExtendTo);
        return true;
      }
      if (d.vhCheck) {
        const car = (fleet().cars || []).find((c) => c.vehicleId === Number(d.vhCheck));
        if (car) openDialog({ type: 'check', car });
        return true;
      }
      if (d.vhModel) { ctx.openModel(d.vhModel); return true; }
      if (d.vhStatus) { const v = byId(d.vhStatus); if (v) openDialog({ type: 'status', vehicle: v, kind: 'rent' }); return true; }
      if (d.vhDoc) { ctx.openContract(Number(d.vhDoc)); return true; }
      if (d.vhClient) { ctx.openClient(Number(d.vhClient)); return true; }
      // Б1: из окна «Сменить статус» — полная форма возврата или договор выдачи
      if (d.vhToreturn) {
        const car = (fleet().cars || []).find((c) => c.vehicleId === Number(d.vhToreturn));
        closeDialog();
        ctx.openReturn(Number(d.vhToreturn), car?.holder?.kind === 'rent' ? car.holder.docId || 0 : 0);
        return true;
      }
      if (d.vhToissue) closeDialog();
      if (d.vhNewdoc || d.vhToissue) {
        // Новый договор: техника выбрана; клиент и даты — из текущей брони или аренды, если есть
        const car = (fleet().cars || []).find((c) => String(c.id) === String(d.vhNewdoc || d.vhToissue));
        if (car) {
          const h = car.holder;
          ctx.newContract({
            vehicleId: car.vehicleId,
            from: h?.kind === 'reserve' && h.from ? `${h.from}T12:00` : undefined,
            to: h?.to ? `${h.to}T12:00` : undefined,
            renter: car.renter ? { name: car.renter.name, phone: car.renter.phone || '' } : undefined,
            // Бронь из «＋ Операция» с этими датами — договор сразу по ней (предоплата учтена)
            autoBooking: h?.kind === 'reserve' ? true : undefined
          });
        }
        return true;
      }
      if (d.vhKind) {
        // Бронь — в форме брони «＋ Операция»: там сумма аренды и предоплата
        if (d.vhKind === 'reserve' && st.dialog?.type === 'status' && ctx.canBook?.()) {
          const form = document.querySelector('#vh-dialog [data-vh-status-form]');
          const typed = form ? Object.fromEntries(new FormData(form)) : {};
          const v = st.dialog.vehicle;
          closeDialog();
          ctx.openBooking({ vehicleId: v.id, bookFrom: typed.from || '', bookTo: typed.to || '', clientName: typed.clientName || '', clientPhone: typed.clientPhone || '' });
          return true;
        }
        if (st.dialog?.type === 'status') {
          const form = document.querySelector('#vh-dialog [data-vh-status-form]');
          const typed = form ? Object.fromEntries(new FormData(form)) : {};
          openDialog({ ...st.dialog, kind: d.vhKind, prefill: { ...(st.dialog.prefill || {}), ...typed } });
        }
        return true;
      }
      if ('vhNew' in d) openDialog({ kind: 'vehicle', vehicle: null });
      else if (d.vhEdit) openDialog({ kind: 'vehicle', vehicle: byId(d.vhEdit) });
      else if (d.vhAddWs) openDialog({ kind: 'vehicle', vehicle: fromWs(d.vhAddWs) });
      else if (d.vhArchive) { const v = byId(d.vhArchive); if (v) openDialog({ kind: 'archive', plate: v.plate, name: nameOf(v), entry: null }); }
      else if (d.vhArchiveEdit) {
        const r = (fleet().sold || []).find((x) => x.plate === d.vhArchiveEdit);
        if (r) openDialog({ kind: 'archive', plate: r.plate, name: r.model || r.wsModel || '', entry: r });
      } else if (d.vhRestore) restore(d.vhRestore);
      else if (d.vhDelete) remove(Number(d.vhDelete));
      else if ('vhClose' in d) closeDialog();
      return true;
    }

    /** Исправление брони или аренды из карточки */
    async function savePlan(form) {
      const [carId, idx] = form.dataset.vhPlanform.split(':');
      const car = (fleet().cars || []).find((c) => String(c.id) === carId);
      const p = car?.plan?.[Number(idx)];
      if (!p) return;
      const g = (n) => form.elements[n]?.value ?? undefined;
      const btn = form.querySelector('button[type=submit]');
      btn.disabled = true;
      try {
        await api('/fleet/plan/edit', { body: { src: p.src, ref: p.ref, kind: p.kind, vehicleId: car.vehicleId, from: p.kind === 'reserve' || p.src === 'ws' || (g('from') && g('from') !== p.from) ? g('from') : undefined, to: g('to') || null,
          returned: Boolean(form.elements.returned?.checked), clientName: g('clientName'), clientPhone: g('clientPhone') } });
        st.planEdit = null;
        st.msg = { kind: 'ok', text: t('fpl.saved') };
        await ctx.reload();
      } catch (err) {
        btn.disabled = false;
        const box = form.querySelector('.vh-plan__msg') || form.insertAdjacentElement('afterbegin', Object.assign(document.createElement('p'), { className: 'vh-plan__msg warn' }));
        box.textContent = t(`fpl.err.${err.code}`) !== `fpl.err.${err.code}` ? t(`fpl.err.${err.code}`) : t('vh.err.failed');
      }
    }

    function onSubmit(event) {
      if (care.onSubmit(event)) return true;
      const planForm = event.target.closest('[data-vh-planform]');
      if (planForm) { event.preventDefault(); savePlan(planForm); return true; }
      const pickForm = event.target.closest('[data-vh-pkpick-form]');
      if (pickForm) { event.preventDefault(); if (!st.saving) saveParkingPick(pickForm); return true; }
      const plateF = event.target.closest('[data-vh-plate-form]');
      if (plateF) { event.preventDefault(); if (!st.saving) savePlate(plateF); return true; }
      const pkForm = event.target.closest('[data-vh-pk-form]');
      if (pkForm) { event.preventDefault(); if (!st.saving) saveParkingForm(pkForm); return true; }
      const form = event.target.closest('[data-vh-form], [data-vh-archive-form], [data-vh-status-form], [data-vh-check-form]');
      if (!form) return false;
      event.preventDefault();
      if (st.saving) return true;
      if (form.matches('[data-vh-check-form]')) saveCheck(form, event.submitter?.value || 'portal');
      else if (form.matches('[data-vh-form]')) saveVehicle(form);
      else if (form.matches('[data-vh-status-form]')) saveStatus(form);
      else saveArchive(form);
      return true;
    }

    /** Цену продажи вводят только для «Продана» */
    function onChange(event) {
      care.onChange(event);
      // Аренда: дата возврата сегодня или раньше — скорее всего, технику уже вернули
      const planTo = event.target.closest?.('[data-vh-planform] [name="to"]');
      if (planTo) {
        const box = planTo.form.elements.returned;
        if (box) box.checked = Boolean(planTo.value) && planTo.value <= ctx.today();
      }
      const el = event.target;
      if (!el.matches('[data-vh-archive-form] [name=reason]')) return false;
      const price = el.form.querySelector('[name=price]');
      price.closest('.field').hidden = el.value !== 'sold';
      return true;
    }

    return {
      cardBlock, toolbar, renderNotInWs, renderArchive, renderTable, rowAlert, problemBadges, wsLine, investorLine, lastLine, historyBlock, mediaBlock, valueBlock, statusText, filterProblems, view, afterRender,
      planBlock, paymentsBlock,
      /** Открыть карточку из другой вкладки (календарь): вид «карточки» без сохранения выбора */
      showCards: () => { st.view = 'cards'; },
      renterLine: (car) => renterHtml(car),
      parkingLine, partsLine, partsButton,
      onClick, onSubmit, onChange, canEdit, dialogOpen: () => Boolean(st.dialog), oldPlates, wasLine,
      /** Смена статуса из другой вкладки (CRM, договор): вид, даты, клиент заполнены; onSaved — после сохранения */
      openStatus: (vehicleId, kind = 'rent', prefill = {}, onSaved = null) => {
        const v = byId(vehicleId);
        if (!v) return false;
        openDialog({ type: 'status', vehicle: v, kind, prefill, onSaved });
        return true;
      }
    };
  }

  window.STAFF_VEHICLES = { create };
})();
