/* «📥 Перенос из Автопроката» — брони, которые есть только в Автопрокате, переносим в портал по скриншоту.
 *
 * Где: блок во вкладке «🔎 Аналитик» (все брони) и окно из карточки машины («📷 По скриншоту» у строки
 * «Только в Автопрокате»). Скриншот «Редактор брони» (и, если есть, вкладки «Оплаты») — вставить
 * Ctrl+V, перетащить или выбрать файл; можно несколько сразу. ИИ Аналитика читает, сверяет госномер и
 * даты и ставит бронь сам (без отчёта в группу и без новых денег) или просит «Проверить».
 * У аренды видно, идёт она или закончилась, когда появилась в Автопрокате и как менялся её конец. Законченная
 * остаётся в списке, пока её не внесут или не отметят «Ошибка в Автопрокате» (решение владельца 25.12).
 * Переносить могут владелец, админ и менеджеры. Сервер: server/src/wsImport.js (/api/staff/wsimport…).
 */
(function () {
  'use strict';

  const POLL_MS = 3000;
  const STATE_ICON = { reading: '⏳', check: '❓', done: '✅', undone: '↩️', exists: 'ℹ️', dropped: '🗑' };

  function create(ctx) {
    const { api, t, esc } = ctx;
    // fix: то, что сотрудник вписал в карточке «❓ Проверить» ({ [id]: { phone, name, from, to, vehicleId } }),
    // чтобы обновление списка (каждые 3 с, пока Аналитик читает) не стирало набранное
    const st = { data: null, loading: false, failed: false, plate: '', sig: null, msg: null, busy: '', timer: null, uploading: 0, fix: {} };
    const num = (n) => Number(n || 0).toLocaleString(ctx.locale());
    const day = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '…');
    const money = (n, cur) => (!n ? '—' : !cur || cur === 'THB' ? `${num(n)} ฿` : `${num(n)} ${cur}`);
    const tOr = (key, fallback, vars) => { const v = t(key, vars); return v === key ? fallback : v; };

    /* ------------------------------------------------------------ Данные */

    async function load() {
      if (st.loading) return;
      st.loading = true;
      try {
        st.data = await api(`/wsimport${st.plate ? `?plate=${encodeURIComponent(st.plate)}` : ''}`);
        st.failed = false;
        // Переносы, которые были до открытия страницы; новые показываем сверху в «Только что»
        if (!st.known) st.known = new Set((st.data.imports || []).map((x) => x.id));
        // «Загружено, Аналитик читает» — снять, когда всё прочитано
        if (st.msg && !st.msg.error && !st.data.reading && !st.uploading) st.msg = null;
      } catch {
        st.failed = true;
      }
      st.loading = false;
      paint();
      clearTimeout(st.timer);
      // Скриншот читается (10–30 с) — обновлять, пока не прочитан
      if (st.data?.reading || st.uploading) st.timer = setTimeout(() => { if (shown()) load(); }, POLL_MS);
    }
    const shown = () => Boolean(document.getElementById('wsi-block') || document.getElementById('wsi-modal')?.open);

    /* ------------------------------------------------------------ Вид */

    /** Блок во вкладке «🔎 Аналитик» */
    function block() {
      if (!st.data && !st.loading && !st.plate) setTimeout(load, 0);
      return `<section class="card wsi" id="wsi-block">${inner()}</section>`;
    }
    function paint() {
      const el = document.getElementById('wsi-block');
      if (el && !st.plate) el.innerHTML = inner();
      const dlg = document.getElementById('wsi-modal');
      if (dlg?.open) dlg.querySelector('.wsi-m')?.replaceChildren(...frag(inner()));
    }
    const frag = (html) => { const tpl = document.createElement('template'); tpl.innerHTML = html; return [...tpl.content.childNodes]; };

    function inner() {
      const d = st.data;
      const head = `<h3>📥 ${esc(t('wsi.title'))}${d?.rows?.length ? ` <span class="wsi-n">${d.rows.length}</span>` : ''}</h3>`;
      if (st.failed) return `${head}<p class="empty">${esc(t('app.loadFailed'))}</p>`;
      if (!d) return `${head}<p class="muted">${esc(t('app.loading'))}</p>`;
      const msg = st.msg ? `<p class="md-status${st.msg.error ? ' is-error' : ''}" role="status">${esc(st.msg.text)}</p>` : '';
      const open = d.imports.filter((x) => ['reading', 'check', 'exists'].includes(x.state));
      const finished = d.imports.filter((x) => ['done', 'undone'].includes(x.state));
      // Сверху: перенесённые при вас и те, где ждём ответа «тот же клиент?»
      const fresh = finished.filter((x) => !st.plate && (!st.known?.has(x.id) || (x.state === 'done' && x.siblings?.length && !x.same)));
      const done = finished.filter((x) => !fresh.includes(x));
      const loose = (d.shots || []).filter((s) => !st.plate);
      return `${head}
        <ol class="wsi-steps jr-small">${['wsi.step1', 'wsi.step2', 'wsi.step3'].map((k) => `<li>${esc(t(k))}</li>`).join('')}</ol>
        ${drop()}${msg}
        ${loose.length ? `<ul class="wsi-list">${loose.map(shotRow).join('')}</ul>` : ''}
        ${open.length ? `<h4>❓ ${esc(t('wsi.check'))}</h4><ul class="wsi-list">${open.map(impCard).join('')}</ul>` : ''}
        ${fresh.length ? `<h4>✅ ${esc(t('wsi.recent'))}</h4><ul class="wsi-list">${fresh.map(impCard).join('')}</ul>` : ''}
        ${d.rows.length ? `<h4>🗂 ${esc(t('wsi.wsOnly', { n: d.rows.length }))}</h4>${d.rows.some((r) => r.ended) ? `<p class="jr-small muted wsi-note">${esc(t('wsi.overNote'))}</p>` : ''}<ul class="wsi-list">${d.rows.map(wsRow).join('')}</ul>`
          : `<p class="ok-line">✅ ${esc(t('wsi.none'))}</p>`}
        ${done.length ? `<details class="wsi-done"${st.plate ? ' open' : ''}><summary>✅ ${esc(t('wsi.done', { n: done.length }))}</summary><ul class="wsi-list">${done.map(impCard).join('')}</ul></details>` : ''}
        ${d.mistakes?.length ? `<details class="wsi-done"><summary>✖ ${esc(t('wsi.mistakes', { n: d.mistakes.length }))}</summary><ul class="wsi-list">${d.mistakes.map(mistakeRow).join('')}</ul></details>` : ''}`;
    }

    function drop() {
      const busy = st.uploading ? ` · ⏳ ${esc(t('wsi.uploading', { n: st.uploading }))}` : '';
      const target = st.sig ? `<small class="wsi-drop__for">${esc(t('wsi.for', { what: rowName(st.data?.rows?.find((r) => r.sig === st.sig)) }))}
        <button type="button" class="link jr-small" data-wsi-unfor>× ${esc(t('wsi.forOff'))}</button></small>` : '';
      return `<div class="wsi-drop" data-wsi-drop tabindex="0">
        <span>📷 ${esc(t('wsi.drop'))}${busy}</span>${target}
        <button type="button" class="btn btn--small" data-wsi-pick>${esc(t('wsi.pick'))}</button>
        <input type="file" accept="image/*" multiple hidden data-wsi-file>
      </div>`;
    }
    const rowName = (r) => (r ? `${r.kind === 'rent' ? `🔑 ${t('wsi.rent')} ` : ''}${r.model || ''} #${r.plate} · ${r.fromOpen ? '…' : day(r.from)}–${r.to ? day(r.to) : '…'}` : '');

    /**
     * Бронь только в Автопрокате: машина, даты и кнопка. «📷 Загрузить скриншот» сразу открывает выбор файла
     * (и Ctrl+V тоже пойдёт к этой брони); перенос уже ждёт проверки — «👁 Открыть» и значок ведут к его карточке
     */
    function wsRow(r) {
      const imp = r.import;
      const waits = imp && ['check', 'exists'].includes(imp.state);
      const label = imp ? `${STATE_ICON[imp.state] || ''} ${esc(t(`wsi.st.${imp.state}`))}` : '';
      const state = !imp ? ''
        : waits ? `<button type="button" class="wsi-st wsi-st--${imp.state} wsi-st--go" data-wsi-goto="${imp.id}">${label}</button>`
          : `<span class="wsi-st wsi-st--${imp.state}">${label}</span>`;
      const on = st.sig === r.sig;
      const btn = waits ? `<button type="button" class="btn btn--small btn--primary" data-wsi-goto="${imp.id}">👁 ${esc(t('wsi.see'))}</button>`
        : imp?.state === 'reading' ? ''
          : `<button type="button" class="btn btn--small${on ? ' btn--primary' : ''}" data-wsi-up="${esc(r.sig)}">📷 ${esc(t('wsi.shot'))}</button>`;
      // «Ошибка в Автопрокате»: такой аренды не было. Скриншот уже ждёт проверки — сначала решают его
      const wrong = r.kind === 'rent' && !waits && imp?.state !== 'reading'
        ? `<button type="button" class="btn btn--small" data-wsi-mistake="${esc(r.sig)}"${st.busy ? ' disabled' : ''}>✖ ${esc(t('wsi.mistake'))}</button>` : '';
      // Аренда сейчас только в Автопрокате — «🔑 аренда»; началась раньше окна Автопроката — «раньше 28.11»
      const kind = r.kind === 'rent' ? `<span class="wsi-kind">🔑 ${esc(t('wsi.rent'))}</span> ` : '';
      const from = r.fromOpen ? t('wsi.before', { day: day(r.from) }) : day(r.from);
      return `<li class="wsi-row${on ? ' is-on' : ''}">
        <span class="wsi-row__main"><b>${kind}${esc(r.model || '—')} #${esc(r.plate)}</b>
          <small>${esc(from)} → ${r.to ? esc(day(r.to)) : esc(t('wsi.open', { day: day(r.seen) }))}</small>${phaseOf(r)}</span>
        ${state}${btn}${wrong}
      </li>`;
    }
    const stamp = (iso) => new Date(iso).toLocaleString(ctx.locale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' });
    const bkkDay = (ms) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
    const isRunning = (r) => !r.ended && r.kind === 'rent';
    /** Что с ней сейчас: идёт, закончится сегодня или закончилась; когда появилась в Автопрокате и как менялся её конец */
    function phaseOf(r) {
      if (r.kind !== 'rent') return `<small class="wsi-ph">📅 ${esc(t('wsi.ph.book'))}</small>`;
      const s = r.story;
      const end = s?.endAt || r.endAt || '';
      const at = end ? stamp(end) : '';
      const text = r.ended ? t('wsi.ph.over', { at: at || day(r.to) })
        : !end || !r.to ? t('wsi.ph.open')
          : bkkDay(Date.parse(end)) === bkkDay(Date.now()) ? t('wsi.ph.today', { time: new Date(end).toLocaleTimeString(ctx.locale(), { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' }) })
            : t('wsi.ph.now', { at });
      const more = [
        s?.seenAt ? t('wsi.seen', { at: stamp(s.seenAt) }) : '',
        ...(s?.changes || []).map((c) => t('wsi.endWas', { at: stamp(c.at), from: day(bkkDay(Date.parse(c.from))), to: day(bkkDay(Date.parse(c.to))) }))
      ].filter(Boolean);
      return `<small class="wsi-ph wsi-ph--${isRunning(r) ? 'now' : 'over'}">${isRunning(r) ? '🟢' : '🏁'} ${esc(text)}</small>${more.map((x) => `<small>🕒 ${esc(x)}</small>`).join('')}`;
    }
    /** Отмеченная «Ошибка в Автопрокате»: кто и когда, «Вернуть» — снова в список */
    function mistakeRow(m) {
      return `<li class="wsi-row"><span class="wsi-row__main"><b>${esc(m.model || '')} #${esc(m.plate)}</b>
          <small>${esc(day(m.from))} → ${esc(m.to ? day(m.to) : '…')} · ${esc(t('wsi.mistakeBy', { by: m.by || '—', at: stamp(m.at) }))}</small></span>
        <button type="button" class="btn btn--small" data-wsi-unmistake="${esc(m.sig)}"${st.busy ? ' disabled' : ''}>↩️ ${esc(t('wsi.unmistake'))}</button></li>`;
    }

    /** Скриншот, который ни к чему не привязан: читается или не получился */
    function shotRow(s) {
      const text = s.state === 'reading' ? `⏳ ${t('wsi.reading')}` : `⚠️ ${tOr(`wsi.err.${s.error}`, t('wsi.err.other'), { e: s.error })}`;
      return `<li class="wsi-row wsi-row--shot">${thumb(s.id)}<span class="wsi-row__main"><b>${esc(text)}</b><small>${esc(s.by || '')}</small></span>
        ${s.state === 'reading' ? '' : `<button type="button" class="btn btn--small" data-wsi-dropshot="${s.id}">🗑 ${esc(t('wsi.del'))}</button>`}</li>`;
    }
    // Нажатие на миниатюру — общий просмотр фото портала (img[data-zoom])
    const thumb = (id) => `<span class="wsi-thumb"><img src="${ctx.apiBase}/wsimport/shot?id=${id}" alt="" loading="lazy" data-zoom></span>`;

    /** Перенос: что прочитано со скриншота, что сделано, что уточнить, кнопки */
    function impCard(x) {
      const s = x.shot;
      const why = x.why ? ` · ${tOr(`wsi.why.${x.why}`, x.why)}` : '';
      const who = x.analyst ? `🔎 ${t('wsi.byAnalyst')}` : x.by;
      const rent = x.kind === 'rent';
      const head = `<span class="wsi-st wsi-st--${x.state}">${STATE_ICON[x.state] || ''} ${esc(t(`wsi.st.${x.state}`))}${esc(why)}</span>${rent ? ` <span class="wsi-kind">🔑 ${esc(t('wsi.rent'))}</span>` : ''}`;
      const lines = [
        s.client || s.phone ? `👤 ${[s.client, s.phone].filter(Boolean).join(' · ')}` : '',
        `📅 ${day(s.start)} ${s.startTime || ''} → ${day(s.end)} ${s.endTime || ''}${s.days ? ` · ${t('wsi.days', { n: s.days })}` : ''}`,
        s.perDay ? `🧮 ${s.tariff ? `${s.tariff}: ` : ''}${num(s.perDay)} × ${s.days} = ${money(s.rent || s.perDay * s.days)}` : s.total ? `🧮 ${money(s.total)}` : '',
        s.deposit ? `🔒 ${t('wsi.deposit')}: ${money(s.deposit, s.depositCurrency)}` : '',
        s.extras.length ? `➕ ${s.extras.map((e) => `${e.name}${e.qty > 1 ? ` ×${e.qty}` : ''}${e.thb ? ` ${money(e.thb)}` : ''}`).join(', ')}` : '',
        s.issuePlace ? `📍 ${s.issuePlace}` : ''
      ].filter(Boolean);
      const pay = x.prepaid?.amount ? `<p class="jr-small">💰 ${esc(t('wsi.prepaid', { sum: money(x.prepaid.amount) }))} · ${esc(x.prepaid.found
        ? t({ group: 'wsi.payGroup', cashbook: 'wsi.payCashbook' }[x.prepaid.found.src] || 'wsi.payPortal', { text: x.prepaid.found.text })
        : x.state === 'done' ? t('wsi.payAsk') : t('wsi.payLater'))}</p>` : '';
      const place = x.placeFrom && x.placeFrom !== 'ws'
        ? `<p class="jr-small">📍 ${esc(t(x.placeFrom === 'chat' ? 'wsi.placeChat' : 'wsi.placeGroup'))}${x.placeQuote ? `: «${esc(x.placeQuote)}»` : ''}</p>` : '';
      const ask = x.state === 'done' && x.ask.length ? `<p class="wsi-ask">❓ ${esc(t('wsi.ask', { list: x.ask.map((a) => t(`wsi.ask.${a}`)).join(', ') }))}</p>` : '';
      const sibs = x.siblings.length && !x.same ? `<div class="wsi-same"><p>🚗 ${esc(t('wsi.same', { list: x.siblings.map((y) => `${y.model || ''} #${y.plate}`).join(', ') }))}</p>
          <button type="button" class="btn btn--small btn--primary" data-wsi-same="${x.id}:yes">✓ ${esc(t('wsi.sameYes'))}</button>
          <button type="button" class="btn btn--small" data-wsi-same="${x.id}:no">${esc(t('wsi.sameNo'))}</button></div>`
        : x.same ? `<p class="jr-small muted">🚗 ${esc(t(x.same.answer === 'yes' ? 'wsi.sameDone' : 'wsi.sameSkip', { by: x.same.by || '' }))}</p>`
        : x.parent ? `<p class="jr-small muted">🚗 ${esc(t('wsi.sameOf', { plate: st.data?.imports?.find((y) => y.id === x.parent)?.plate || '—' }))}</p>` : '';
      const dis = st.busy ? ' disabled' : '';
      const btns = [
        x.state === 'check' ? `<button type="button" class="btn btn--small btn--primary" data-wsi-act="apply:${x.id}"${dis}>✅ ${esc(t(x.why === 'other_dates' ? 'wsi.applyShot' : rent ? 'wsi.applyRent' : 'wsi.apply'))}</button>` : '',
        // «Убрать» — только когда скриншот не тот (или такая бронь уже есть в портале)
        ['check', 'exists'].includes(x.state) ? `<button type="button" class="btn btn--small" data-wsi-act="drop:${x.id}"${dis}>🗑 ${esc(t(x.state === 'check' ? 'wsi.wrongShot' : 'wsi.del'))}</button>` : '',
        x.state === 'done' && x.opState !== 'issued' && x.opState !== 'cancelled' ? `<button type="button" class="btn btn--small" data-wsi-act="undo:${x.id}"${dis}>↩️ ${esc(t('wsi.undo'))}</button>` : '',
        x.opId && ctx.openOpsCard ? `<button type="button" class="link jr-small" data-wsi-op="${x.opId}">📅 ${esc(t('wsi.openBooking'))}</button>` : '',
        `<button type="button" class="link jr-small" data-wsi-car="${esc(x.plate)}">🚗 #${esc(x.plate)}</button>`
      ].filter(Boolean).join(' ');
      return `<li class="wsi-imp wsi-imp--${x.state}" id="wsi-imp-${x.id}">
        <div class="wsi-imp__head">${head}<small class="muted">${esc(who || '')} · ${esc(when(x.at))}</small></div>
        <div class="wsi-imp__body">
          <div class="wsi-thumbs">${x.shots.map((s2) => thumb(s2.id)).join('')}</div>
          <div><b>${esc(s.model || '')} #${esc(x.plate || s.plate || '—')}</b>${lines.map((l) => `<div class="jr-small">${esc(l)}</div>`).join('')}</div>
        </div>
        ${rent && x.state !== 'done' ? `<p class="jr-small muted">🔑 ${esc(t(x.past || (s.end && s.end < bkkDay(Date.now())) ? 'wsi.rentNotePast' : 'wsi.rentNote'))}</p>` : ''}${fixBox(x)}${pay}${place}${ask}${sibs}
        <div class="wsi-btns">${btns}</div>
      </li>`;
    }

    /**
     * «❓ Проверить»: строка «Что сделать» и поля для того, чего нет на скриншоте —
     * телефон (обязательно, если его нет), имя (по желанию), даты, машина из парка; даты не совпали — обе пары рядом
     */
    function fixBox(x) {
      if (x.state !== 'check') return '';
      const s = x.shot;
      const v = st.fix[x.id] || {};
      const todo = tOr(`wsi.todo.${x.why}`, t('wsi.todo.other', { why: tOr(`wsi.why.${x.why}`, x.why || '') }));
      const input = (name, type, label, need, extra = '') => `<label class="wsi-fix__f"><span>${esc(label)}${need ? ' *' : ''}</span>
        <input type="${type}" name="${name}" value="${esc(v[name] || '')}" data-wsi-fixin="${x.id}"${extra}></label>`;
      const fields = [];
      if (x.why === 'no_client') fields.push(input('phone', 'tel', t('wsi.f.phone'), true, ' inputmode="tel" autocomplete="off"'));
      // Имя не прочитано (а клиентов сотрудник видит — иначе там «•••»): можно вписать, можно оставить пустым
      if (!s.client && ['no_client', 'confirm', 'no_ws', 'no_dates', 'no_car'].includes(x.why)) fields.push(input('name', 'text', t('wsi.f.name'), false, ` placeholder="${esc(t('wsi.f.nameHint'))}" autocomplete="off"`));
      if (x.why === 'no_dates' || !s.start || !s.end) {
        fields.push(input('from', 'date', t('wsi.f.from'), true), input('to', 'date', t('wsi.f.to'), true));
      }
      if (x.why === 'no_car') {
        const cars = st.data?.cars || [];
        fields.push(`<label class="wsi-fix__f wsi-fix__f--wide"><span>${esc(t('wsi.f.car'))} *</span>
          <select name="vehicleId" data-wsi-fixin="${x.id}"><option value="">—</option>${cars.map((c) => `<option value="${c.id}"${String(v.vehicleId) === String(c.id) ? ' selected' : ''}>${esc(`${c.model} #${c.plate}`)}</option>`).join('')}</select></label>`);
      }
      const both = x.why === 'other_dates'
        ? `<p class="jr-small">📷 ${esc(t('wsi.datesShot'))}: <b>${esc(`${day(s.start)}–${day(s.end)}`)}</b> · 🗂 ${esc(t('wsi.datesWs'))}: <b>${esc(`${day(x.from)}–${x.to ? day(x.to) : '…'}`)}</b></p>` : '';
      return `<div class="wsi-fix" data-wsi-fix="${x.id}"><p class="wsi-todo">👉 ${esc(todo)}</p>${both}
        ${fields.length ? `<div class="wsi-fix__fields">${fields.join('')}</div>` : ''}</div>`;
    }

    /** Поля карточки → { fix } для «Внести бронь»; не хватает обязательного — подсказка и курсор в поле */
    function fixOf(id) {
      const box = document.querySelector(`[data-wsi-fix="${id}"]`);
      if (!box) return { fix: null };
      const val = (n) => box.querySelector(`[name="${n}"]`)?.value?.trim() || '';
      const fix = { phone: val('phone'), name: val('name'), from: val('from'), to: val('to'), vehicleId: val('vehicleId') };
      const miss = (n, key) => { const el = box.querySelector(`[name="${n}"]`); return el && !fix[n] ? { el, key } : null; };
      const bad = (box.querySelector('[name="phone"]') && fix.phone.replace(/\D/g, '').length < 6 ? { el: box.querySelector('[name="phone"]'), key: 'wsi.need.phone' } : null)
        || miss('from', 'wsi.need.dates') || miss('to', 'wsi.need.dates') || miss('vehicleId', 'wsi.need.car')
        || (fix.from && fix.to && fix.to < fix.from ? { el: box.querySelector('[name="to"]'), key: 'wsi.err.date_order' } : null);
      if (bad) return { bad };
      const clean = Object.fromEntries(Object.entries(fix).filter(([, x]) => x));
      return { fix: Object.keys(clean).length ? clean : null };
    }
    const when = (iso) => (iso ? new Date(iso).toLocaleString(ctx.locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' }) : '');

    /* ------------------------------------------------------------ Окно (карточка машины) */

    function modalEl() {
      let dlg = document.getElementById('wsi-modal');
      if (dlg) return dlg;
      dlg = document.createElement('dialog');
      dlg.id = 'wsi-modal';
      dlg.className = 'sheet wsi-modal';
      dlg.addEventListener('close', () => {
        const changed = st.changed;
        st.plate = '';
        st.sig = null;
        st.msg = null;
        st.changed = false;
        st.data = null;
        if (changed) ctx.afterChange?.();
        if (document.getElementById('wsi-block')) load();
      });
      document.body.appendChild(dlg);
      return dlg;
    }
    /** Окно по одной машине; from — день начала брони Автопроката, к которой сразу привязывать скриншот */
    function open(plate, from = '') {
      const dlg = modalEl();
      st.plate = String(plate || '');
      st.sig = null;
      st.msg = null;
      st.data = null;
      dlg.innerHTML = `<div class="sheet__body">
        <div class="sheet__head"><h2>📥 ${esc(t('wsi.title'))}</h2><button type="button" class="icon-btn icon-btn--plain" data-wsi-close aria-label="${esc(t('vh.close'))}">×</button></div>
        <div class="wsi wsi-m">${inner()}</div></div>`;
      if (!dlg.open) dlg.showModal();
      load().then(() => {
        // Нажали у одной брони (или она у машины одна) — скриншот сразу к ней
        const rows = st.data?.rows || [];
        const row = rows.find((r) => from && r.from === from) || (rows.length === 1 ? rows[0] : null);
        if (row) { st.sig = row.sig; paint(); }
      });
    }

    /* ------------------------------------------------------------ Загрузка скриншотов */

    async function upload(files) {
      const list = [...files].filter((f) => f && /^image\//.test(f.type));
      if (!list.length) return;
      st.msg = null;
      st.uploading += list.length;
      paint();
      let failed = 0;
      for (const f of list) {
        try {
          const blob = await ctx.prepareShot(f);
          await ctx.uploadImage(`/wsimport/shot${st.sig ? `?sig=${encodeURIComponent(st.sig)}` : ''}`, blob);
          st.changed = true;
        } catch (err) {
          failed += 1;
          st.msg = { error: true, text: t('wsi.upFail', { e: err.code || err.status || '' }) };
        }
        st.uploading -= 1;
      }
      if (!failed) st.msg = { text: t('wsi.upOk', { n: list.length }) };
      await load();
    }

    async function act(what, id, extra = {}) {
      st.busy = `${what}:${id}`;
      st.msg = null;
      paint();
      try {
        await api('/wsimport/act', { method: 'POST', body: { act: what, id: Number(id), ...extra } });
        st.changed = true;
        const rentDone = what === 'apply' && st.data?.imports?.find((y) => y.id === Number(id))?.kind === 'rent';
        st.msg = { text: t(rentDone ? 'wsi.ok.rent' : `wsi.ok.${what}`) };
      } catch (err) {
        st.msg = { error: true, text: tOr(`wsi.err.${err.code}`, t('wsi.err.other', { e: err.code || '' })) };
      }
      st.busy = '';
      await load();
      ctx.afterChange?.();
    }

    /* ------------------------------------------------------------ События: всё через data-wsi-* */

    const inside = (el) => el.closest('#wsi-block, #wsi-modal');
    document.addEventListener('click', (event) => {
      const el = event.target.closest('[data-wsi-open], [data-wsi-close], [data-wsi-pick], [data-wsi-up], [data-wsi-unfor], [data-wsi-goto], [data-wsi-act], [data-wsi-same], [data-wsi-op], [data-wsi-car], [data-wsi-dropshot], [data-wsi-mistake], [data-wsi-unmistake]');
      if (!el || (!el.dataset.wsiOpen && !inside(el))) return;
      event.preventDefault();
      event.stopPropagation();
      const ds = el.dataset;
      if (ds.wsiOpen) { open(ds.wsiOpen, ds.wsiFrom || ''); return; }
      if ('wsiClose' in ds) { document.getElementById('wsi-modal')?.close(); return; }
      if ('wsiPick' in ds) { el.parentElement.querySelector('[data-wsi-file]')?.click(); return; }
      // «📷 Загрузить скриншот» у брони: скриншот пойдёт к ней, выбор файла открывается сразу (Ctrl+V — тоже к ней)
      if (ds.wsiUp) {
        const where = inside(el) || document; // до перерисовки: потом кнопка уже не в документе
        st.sig = ds.wsiUp;
        paint();
        where.querySelector('[data-wsi-file]')?.click();
        where.querySelector('[data-wsi-drop]')?.focus({ preventScroll: true });
        return;
      }
      if ('wsiUnfor' in ds) { st.sig = null; paint(); return; }
      if (ds.wsiGoto) { goto(ds.wsiGoto); return; }
      if (ds.wsiAct) {
        const [what, id] = ds.wsiAct.split(':');
        if (what === 'undo' && !window.confirm(t('wsi.undoAsk'))) return;
        if (what === 'apply') {
          const { fix, bad } = fixOf(id);
          if (bad) { st.msg = { error: true, text: t(bad.key) }; paint(); document.querySelector(`[data-wsi-fix="${id}"] [name="${bad.el.name}"]`)?.focus(); return; }
          act(what, id, fix ? { fix } : {}).then(() => { if (!st.msg?.error) delete st.fix[id]; });
          return;
        }
        act(what, id);
        return;
      }
      if (ds.wsiSame) { const [id, answer] = ds.wsiSame.split(':'); act('same', id, { answer }); return; }
      if (ds.wsiMistake) {
        const row = st.data?.rows?.find((r) => r.sig === ds.wsiMistake);
        if (row && window.confirm(t('wsi.mistakeAsk', { what: rowName(row) }))) act('mistake', 0, { sig: row.sig });
        return;
      }
      if (ds.wsiUnmistake) { act('unmistake', 0, { sig: ds.wsiUnmistake }); return; }
      if (ds.wsiDropshot) { act('drop', 0, { shot: Number(ds.wsiDropshot) }); return; }
      if (ds.wsiOp) { ctx.openOpsCard(Number(ds.wsiOp)); return; }
      if (ds.wsiCar) { document.getElementById('wsi-modal')?.close(); ctx.openVehicle(ds.wsiCar); }
    }, true);
    // Набранное в полях «❓ Проверить» — помнить между обновлениями списка
    const remember = (event) => {
      const el = event.target.closest?.('[data-wsi-fixin]');
      if (!el) return;
      const id = el.dataset.wsiFixin;
      st.fix[id] = { ...(st.fix[id] || {}), [el.name]: el.value };
    };
    document.addEventListener('input', remember, true);
    document.addEventListener('change', remember, true);
    /** К карточке переноса: прокрутить и подсветить */
    function goto(id) {
      const card = document.getElementById(`wsi-imp-${id}`);
      if (!card) return;
      card.closest('details')?.setAttribute('open', '');
      card.scrollIntoView({ block: 'center', behavior: 'smooth' });
      card.classList.add('is-flash');
      setTimeout(() => card.classList.remove('is-flash'), 1600);
      card.querySelector('[data-wsi-fixin]')?.focus({ preventScroll: true });
    }
    document.addEventListener('change', (event) => {
      const input = event.target.closest?.('[data-wsi-file]');
      if (!input) return;
      upload(input.files);
      input.value = '';
    }, true);
    // Перетащить файлы на поле
    document.addEventListener('dragover', (event) => {
      const zone = event.target.closest?.('[data-wsi-drop]');
      if (!zone) return;
      event.preventDefault();
      zone.classList.add('is-over');
    });
    document.addEventListener('dragleave', (event) => event.target.closest?.('[data-wsi-drop]')?.classList.remove('is-over'));
    document.addEventListener('drop', (event) => {
      const zone = event.target.closest?.('[data-wsi-drop]');
      if (!zone) return;
      event.preventDefault();
      zone.classList.remove('is-over');
      upload(event.dataTransfer?.files || []);
    });
    // Ctrl+V: окно открыто или блок на экране, а курсор не в поле ввода
    document.addEventListener('paste', (event) => {
      const where = document.getElementById('wsi-modal')?.open ? document.getElementById('wsi-modal') : document.getElementById('wsi-block');
      if (!where) return;
      const a = document.activeElement;
      if (a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && a.type !== 'file')) && !inside(a)) return;
      const files = [...(event.clipboardData?.items || [])].filter((i) => i.kind === 'file' && /^image\//.test(i.type)).map((i) => i.getAsFile());
      if (!files.length) return;
      event.preventDefault();
      upload(files);
    });

    /** Кнопка «📷 По скриншоту» у брони «только в Автопрокате» (карточка машины) */
    const button = (plate, from) => (ctx.canUse?.() ? `<button type="button" class="link jr-small" data-wsi-open="${esc(plate)}" data-wsi-from="${esc(from || '')}">📷 ${esc(t('wsi.byShot'))}</button>` : '');

    return { block, open, load, button, canUse: () => Boolean(ctx.canUse?.()) };
  }

  window.STAFF_WSIMPORT = { create };
})();
