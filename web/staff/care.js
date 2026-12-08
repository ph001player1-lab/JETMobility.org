/*
 * «Парк»: налог и ОСАГО (พ.ร.บ.), КАСКО и сервисная книжка техники.
 * В карточке: до какой даты налог (цвет: истёк / меньше 30 дней / в порядке) и «Продлено»;
 * сервисная книжка — следующее ТО и записи (дата, пробег, масло, фильтры…), «＋ Запись».
 * Над списком: фильтры «Налог/ОСАГО (n)» и «Нужно ТО (n)», загрузка дат налога из Excel.
 * Состояния считает сервер (fleet.care.byVehicle). Тексты — i18n (cr.*).
 */
(function () {
  'use strict';

  const WORKS = ['oil', 'oil_filter', 'air_filter', 'brakes', 'tires', 'other'];
  const DEFAULT_ON = ['oil', 'oil_filter'];

  function create(ctx) {
    const { api, t, esc } = ctx;
    const st = { onlyTax: false, onlyService: false, renew: null, adding: null, books: new Map(), imp: null };
    const care = () => ctx.fleet().care || {};
    const stateOf = (id) => care().byVehicle?.[id] || null;
    const dmy = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '');
    const num = (n) => new Intl.NumberFormat('en-US').format(n);
    const addYear = (iso) => `${Number(iso.slice(0, 4)) + 1}${iso.slice(4)}`;
    const errText = (err) => {
      const key = `cr.err.${err.code}`;
      return t(key) !== key ? t(key) : t('vh.err.failed');
    };

    /* ------------------------------------------------- Налог, ОСАГО, КАСКО */

    function docText(s) {
      if (!s) return t('cr.noDate');
      if (s.days < 0) return t('cr.expired', { date: dmy(s.until), n: -s.days });
      if (s.days === 0) return t('cr.today', { date: dmy(s.until) });
      return t('cr.until', { date: dmy(s.until), n: s.days });
    }

    function docLine(v, doc, s) {
      const editing = st.renew?.vehicleId === v.id && st.renew.doc === doc;
      const level = s ? s.level : 'none';
      const icon = level === 'expired' ? '⛔' : level === 'soon' ? '⚠️' : level === 'ok' ? '✅' : '▫️';
      const btn = care().renew && !editing
        ? ` <button type="button" class="btn btn--small cr-renew-btn" data-cr-renew="${v.id}:${doc}">${esc(t(s ? 'cr.renew' : 'cr.setDate'))}</button>` : '';
      const form = editing ? `
        <form class="cr-renew" data-cr-renewform="${v.id}:${doc}">
          <label class="field"><span>${esc(t('cr.newUntil'))}</span><input class="search" type="date" name="until" value="${esc(s ? addYear(s.until) : addYear(ctx.today()))}" required></label>
          <button type="submit" class="btn btn--small btn--primary">${esc(t('cr.save'))}</button>
          <button type="button" class="btn btn--small" data-cr-cancel>${esc(t('cr.cancel'))}</button>
          ${s ? `<button type="button" class="link jr-small" data-cr-clear="${v.id}:${doc}">${esc(t('cr.clear'))}</button>` : ''}
          <p class="cr-msg" data-cr-msg></p>
        </form>` : '';
      return `<div class="cr-doc cr-doc--${level}"><span>${icon} <b>${esc(t(doc === 'tax' ? 'cr.tax' : 'cr.casco'))}:</b> ${esc(docText(s))}</span>${btn}${form}</div>`;
    }

    /* ------------------------------------------------------ Сервисная книжка */

    function nextText(s) {
      if (!s || s.level === 'unknown') return t('cr.nextUnknown');
      const parts = [];
      if (s.nextKm !== null) {
        const left = s.kmLeft === null ? '' : s.kmLeft > 0 ? ` (${t('cr.kmLeft', { n: num(s.kmLeft) })})` : ` (${t('cr.kmOver', { n: num(-s.kmLeft) })})`;
        parts.push(`${num(s.nextKm)} ${t('vh.km')}${left}`);
      }
      if (s.nextDate) {
        const left = s.daysLeft > 0 ? ` (${t('cr.daysLeft', { n: s.daysLeft })})` : s.daysLeft === 0 ? ` (${t('cr.dueToday')})` : ` (${t('cr.daysOver', { n: -s.daysLeft })})`;
        parts.push(`${dmy(s.nextDate)}${left}`);
      }
      return t('cr.next', { what: parts.join(t('cr.or')) });
    }

    const worksText = (r) => [...r.works.filter((w) => w !== 'other').map((w) => t(`cr.w.${w}`)), r.other].filter(Boolean).join(', ') || t('cr.w.other');

    function recordsHtml(v) {
      const b = st.books.get(v.id);
      if (!b?.data) return `<p class="muted jr-small">${esc(t('app.loading'))}</p>`;
      const list = b.data.records;
      if (!list.length) return `<p class="muted jr-small">${esc(t('cr.empty'))}</p>`;
      const canDel = (r) => care().deleteAll || (care().service && r.byEmail === care().me && Date.now() - Date.parse(r.at) < 86400000);
      return `<ol class="cr-records">${list.map((r) => `<li>
        <b>${esc(dmy(r.day))}</b>${r.km !== null ? ` · ${esc(num(r.km))} ${esc(t('vh.km'))}` : ''} · ${esc(worksText(r))}
        ${r.note ? `<div class="muted">${esc(r.note)}</div>` : ''}
        <div class="muted jr-small">${esc(r.by)}${r.source.startsWith('op:') ? ` · ${esc(t('cr.fromOp'))}` : ''}${canDel(r) ? ` · <button type="button" class="link" data-cr-del="${r.id}" data-cr-veh="${v.id}">${esc(t('cr.delete'))}</button>` : ''}</div>
      </li>`).join('')}</ol>`;
    }

    function addForm(v) {
      const iv = st.books.get(v.id)?.data?.interval;
      return `
        <form class="cr-add" data-cr-add="${v.id}">
          <div class="vh-grid">
            <label class="field"><span>${esc(t('cr.day'))}</span><input class="search" type="date" name="day" value="${esc(ctx.today())}" max="${esc(ctx.today())}" required></label>
            <label class="field"><span>${esc(t('cr.km'))}</span><input class="search" name="km" inputmode="numeric" value="${esc(v.mileage ?? '')}" autocomplete="off"></label>
          </div>
          <fieldset class="cr-works"><legend>${esc(t('cr.works'))}</legend>
            ${WORKS.map((w) => `<label class="check"><input type="checkbox" name="w_${w}"${DEFAULT_ON.includes(w) ? ' checked' : ''}> ${esc(t(`cr.w.${w}`))}</label>`).join('')}
          </fieldset>
          <label class="field"><span>${esc(t('cr.other'))}</span><input class="search" name="other" maxlength="120" autocomplete="off"></label>
          <label class="field"><span>${esc(t('cr.note'))}</span><input class="search" name="note" maxlength="300" autocomplete="off"></label>
          ${iv ? `<p class="muted jr-small">${esc(t('cr.oilTip', { km: num(iv.km), months: iv.months }))}</p>` : ''}
          <p class="cr-msg" data-cr-msg></p>
          <div class="vh-actions">
            <button type="submit" class="btn btn--small btn--primary">${esc(t('cr.save'))}</button>
            <button type="button" class="btn btn--small" data-cr-cancel>${esc(t('cr.cancel'))}</button>
          </div>
        </form>`;
    }

    function bookBlock(v, s) {
      const open = st.books.get(v.id)?.open || st.adding === v.id;
      const level = s?.level || 'unknown';
      return `<details class="vh-hist cr-book cr-book--${level}" data-cr-book="${v.id}"${open ? ' open' : ''}>
        <summary>🔧 ${esc(t('cr.book'))} · <span class="cr-next">${esc(nextText(s))}</span></summary>
        ${care().service && st.adding !== v.id ? `<div><button type="button" class="btn btn--small" data-cr-addopen="${v.id}">＋ ${esc(t('cr.add'))}</button></div>` : ''}
        ${st.adding === v.id ? addForm(v) : ''}
        <div data-cr-records="${v.id}">${recordsHtml(v)}</div>
      </details>`;
    }

    /** Блок в карточке техники: налог/ОСАГО, КАСКО (если внесено), сервисная книжка */
    function block(v) {
      if (!v?.id) return '';
      const s = stateOf(v.id) || {};
      return `<div class="cr-block">
        ${docLine(v, 'tax', s.tax)}
        ${s.casco || (st.renew?.vehicleId === v.id && st.renew.doc === 'casco') ? docLine(v, 'casco', s.casco) : ''}
        ${bookBlock(v, s.service)}
      </div>`;
    }

    async function loadBook(id, force = false) {
      const b = st.books.get(id) || {};
      st.books.set(id, b);
      if (b.data && !force) return;
      try {
        b.data = await api(`/fleet/service?vehicleId=${id}`);
      } catch {
        b.data = { records: [] };
      }
      // Пока грузили, карточку могли перерисовать — пишем в ту, что сейчас на экране
      const v = (ctx.fleet().vehicles || []).find((x) => x.id === id);
      if (v) for (const box of document.querySelectorAll(`[data-cr-records="${id}"]`)) box.innerHTML = recordsHtml(v);
    }
    document.addEventListener('toggle', (event) => {
      const box = event.target.closest?.('[data-cr-book]');
      if (!box) return;
      const id = Number(box.dataset.crBook);
      const b = st.books.get(id) || {};
      b.open = box.open;
      st.books.set(id, b);
      if (box.open) loadBook(id);
    }, true);

    /* ------------------------------------------------ Фильтры над списком */

    const taxAlert = (car) => ['expired', 'soon'].includes(stateOf(car.vehicleId)?.tax?.level);
    const serviceAlert = (car) => ['due', 'soon'].includes(stateOf(car.vehicleId)?.service?.level);

    function chips(cars) {
      const nTax = cars.filter(taxAlert).length;
      const nService = cars.filter(serviceAlert).length;
      return `${nTax || st.onlyTax ? `<button type="button" class="chip cr-chip--tax" data-cr-only="tax" aria-pressed="${st.onlyTax}">📄 ${esc(t('cr.onlyTax', { n: nTax }))}</button>` : ''}
        ${nService || st.onlyService ? `<button type="button" class="chip cr-chip--service" data-cr-only="service" aria-pressed="${st.onlyService}">🔧 ${esc(t('cr.onlyService', { n: nService }))}</button>` : ''}
        ${care().import ? `<button type="button" class="btn btn--small" data-cr-import>📄 ${esc(t('cr.import'))}</button>` : ''}`;
    }

    function filter(cars) {
      let list = cars;
      if (st.onlyTax) list = list.filter(taxAlert);
      if (st.onlyService) list = list.filter(serviceAlert);
      return list;
    }

    /* ------------------------------------------- Загрузка дат из Excel */

    function impEl() {
      let dlg = document.getElementById('cr-dialog');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'cr-dialog';
        dlg.className = 'sheet vh-sheet';
        document.body.append(dlg);
        dlg.addEventListener('close', () => { st.imp = null; });
      }
      return dlg;
    }

    const STATUS_ICON = { update: '✏️', same: '✓', not_found: '❓', no_plate: '—', no_date: '—' };

    function impHtml() {
      const s = st.imp || {};
      const r = s.result;
      const change = (x) => {
        const parts = [];
        if (x.changes?.tax) parts.push(`${t('cr.tax')}: ${dmy(x.changes.tax[0]) || '—'} → ${dmy(x.changes.tax[1])}`);
        if (x.changes?.casco) parts.push(`${t('cr.casco')}: ${dmy(x.changes.casco[0]) || '—'} → ${dmy(x.changes.casco[1])}`);
        if (!parts.length && x.tax) parts.push(`${t('cr.tax')}: ${dmy(x.tax)}`);
        return parts.join(' · ');
      };
      const rows = r ? r.rows.filter((x) => x.status !== 'no_plate').map((x) => `<tr class="cr-imp--${x.status}">
          <td>${esc(x.plate)}</td><td>${esc(x.vehicle?.name || x.name || '')}</td>
          <td>${STATUS_ICON[x.status]} ${esc(t(`cr.st.${x.status}`))}</td><td>${esc(change(x))}</td></tr>`).join('') : '';
      return `
        <form class="sheet__body vh-form" data-cr-impform>
          <div class="sheet__head">
            <div><div class="muted">${esc(t('tab.fleet'))}</div><h2>${esc(t('cr.imp.title'))}</h2></div>
            <button type="button" class="icon-btn icon-btn--plain" data-cr-impclose aria-label="${esc(t('vh.close'))}">×</button>
          </div>
          <p class="muted jr-small">${esc(t('cr.imp.tip'))}</p>
          <label class="field"><span>${esc(t('cr.imp.file'))}${s.name ? `: <b>${esc(s.name)}</b>` : ''}</span><input type="file" name="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></label>
          ${s.msg ? `<p class="vh-msg vh-msg--${s.msg.kind}" role="status">${esc(s.msg.text)}</p>` : ''}
          ${r ? `<p><b>${esc(t('cr.imp.counts', r.counts))}</b></p>
            ${rows ? `<div class="vh-table-wrap cr-imp-wrap"><table class="vh-table"><thead><tr><th>${esc(t('fl.th.plate'))}</th><th>${esc(t('fl.th.model'))}</th><th></th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}
            ${r.missing.length ? `<p class="muted jr-small">${esc(t('cr.imp.missing', { n: r.missing.length, list: r.missing.map((m) => `${m.name} #${m.plate}`).join(', ') }))}</p>` : ''}` : ''}
          <div class="vh-actions">
            ${r && !r.applied && r.counts.update ? `<button type="button" class="btn btn--primary" data-cr-impapply ${s.busy ? 'disabled' : ''}>${esc(t('cr.imp.apply', { n: r.counts.update }))}</button>` : ''}
            <button type="button" class="btn" data-cr-impclose>${esc(t(r?.applied ? 'vh.close' : 'cr.cancel'))}</button>
          </div>
        </form>`;
    }

    const showImp = () => { const dlg = impEl(); dlg.innerHTML = impHtml(); if (!dlg.open) dlg.showModal(); };

    const readFile = (file) => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('read_failed'));
      reader.readAsDataURL(file);
    });

    async function runImport(apply) {
      const s = st.imp;
      if (!s?.file || s.busy) return;
      s.busy = true;
      s.msg = { kind: 'ok', text: t('app.loading') };
      showImp();
      try {
        s.result = await api('/fleet/docs/import', { body: { file: s.file, apply } });
        s.msg = apply ? { kind: 'ok', text: t('cr.imp.done', { n: s.result.written }) } : null;
        if (apply) await ctx.reload();
      } catch (err) {
        s.msg = { kind: 'error', text: errText(err) };
      }
      s.busy = false;
      if (st.imp === s) showImp();
    }

    /* ------------------------------------------------------- События */

    const pair = (value) => { const [id, doc] = String(value).split(':'); return { vehicleId: Number(id), doc }; };
    const formMsg = (form, text) => { const box = form.querySelector('[data-cr-msg]'); if (box) box.textContent = text; };

    async function saveRenew(form, until) {
      const { vehicleId, doc } = pair(form.dataset.crRenewform);
      form.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      try {
        await api('/fleet/docs', { body: { vehicleId, doc, until } });
        st.renew = null;
        await ctx.reload();
      } catch (err) {
        form.querySelectorAll('button').forEach((b) => { b.disabled = false; });
        formMsg(form, errText(err));
      }
    }

    async function saveRecord(form) {
      const id = Number(form.dataset.crAdd);
      const f = form.elements;
      const works = WORKS.filter((w) => f[`w_${w}`]?.checked);
      const btn = form.querySelector('button[type=submit]');
      btn.disabled = true;
      try {
        const r = await api('/fleet/service', { body: { vehicleId: id, day: f.day.value, km: f.km.value, works, other: f.other.value, note: f.note.value } });
        st.adding = null;
        st.books.set(id, { open: true, data: r.book });
        await ctx.reload();
      } catch (err) {
        btn.disabled = false;
        formMsg(form, errText(err));
      }
    }

    async function deleteRecord(id, vehicleId) {
      if (!window.confirm(t('cr.deleteAsk'))) return;
      try {
        await api('/fleet/service/delete', { body: { id } });
        await loadBook(vehicleId, true);
        await ctx.reload();
      } catch (err) {
        window.alert(errText(err));
      }
    }

    function onClick(event) {
      const el = event.target.closest('[data-cr-renew], [data-cr-cancel], [data-cr-clear], [data-cr-addopen], [data-cr-del], [data-cr-only], [data-cr-import], [data-cr-impclose], [data-cr-impapply]');
      if (!el) return false;
      const d = el.dataset;
      if (d.crRenew) { st.renew = pair(d.crRenew); ctx.rerender(); return true; }
      if ('crCancel' in d) { st.renew = null; st.adding = null; ctx.rerender(); return true; }
      if (d.crClear) { if (window.confirm(t('cr.clearAsk'))) saveRenew(el.closest('form'), ''); return true; }
      if (d.crAddopen) {
        const id = Number(d.crAddopen);
        st.adding = id;
        st.books.set(id, { ...(st.books.get(id) || {}), open: true });
        loadBook(id);
        ctx.rerender();
        return true;
      }
      if (d.crDel) { deleteRecord(Number(d.crDel), Number(d.crVeh)); return true; }
      if (d.crOnly) {
        if (d.crOnly === 'tax') st.onlyTax = !st.onlyTax;
        else st.onlyService = !st.onlyService;
        ctx.rerender();
        return true;
      }
      if ('crImport' in d) { st.imp = {}; showImp(); return true; }
      if ('crImpclose' in d) { impEl().close(); return true; }
      if ('crImpapply' in d) { runImport(true); return true; }
      return false;
    }

    function onSubmit(event) {
      const renew = event.target.closest('[data-cr-renewform]');
      if (renew) { event.preventDefault(); saveRenew(renew, renew.elements.until.value); return true; }
      const add = event.target.closest('[data-cr-add]');
      if (add) { event.preventDefault(); saveRecord(add); return true; }
      if (event.target.closest('[data-cr-impform]')) { event.preventDefault(); return true; }
      return false;
    }

    async function onChange(event) {
      const input = event.target.closest?.('[data-cr-impform] input[type=file]');
      if (!input) return false;
      const file = input.files?.[0];
      if (!file || !st.imp) return true;
      if (file.size > 8 * 1024 * 1024) {
        st.imp = { msg: { kind: 'error', text: t('cr.err.too_big') } };
        showImp();
        return true;
      }
      st.imp = { name: file.name, file: await readFile(file).catch(() => null) };
      if (!st.imp.file) { st.imp.msg = { kind: 'error', text: t('cr.err.bad_file') }; showImp(); return true; }
      runImport(false);
      return true;
    }

    return { block, chips, filter, onClick, onSubmit, onChange };
  }

  window.STAFF_CARE = { create };
})();
