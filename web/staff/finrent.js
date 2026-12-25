/*
 * «Финансы» → «🔎 Сверка аренд» (сервер — server/src/rentRecon.js).
 * Аренды месяца (закрытые и текущие, целиком): сколько должны были — по договору, отчёту группы,
 * брони или тарифу (не по договору — с пометкой «договора нет» / «в договоре нет цены»),
 * сколько записано денег, разница и статус 🟢 / 🟠 / 🔴 / ⚪.
 * «Бесплатно» с причиной: владелец и админ — сразу, менеджер и финансист — ждёт подтверждения.
 * Ниже — деньги без машины: привязать к аренде месяца (или отвязать).
 * Тексты — trRu (словари tr.<язык>.js).
 */
(function () {
  'use strict';

  const STATUS = {
    none: ['🔴', 'Аренда была, денег нет'], part: ['🟠', 'Частично или оплатят при возврате'], paid: ['🟢', 'Оплачено'], free: ['⚪', 'Бесплатно']
  };
  const SRC = {
    contract: 'по договору', contract_free: 'бесплатно по договору (скидка)', group: 'по отчёту в группе', booking: 'по сумме брони', tariff: 'по тарифу', ws: 'по кассе Автопроката', past: 'по прошлой аренде (внесено вручную)', past_free: 'бесплатно (прошлая аренда)', unknown: 'цена неизвестна'
  };
  const PRICE = { no_contract: 'договора нет', no_price: 'в договоре нет цены' };
  const REASON = { partner: 'Партнёр', friend: 'Друг, знакомый', test_drive: 'Тест-драйв', own: 'Своя поездка', other: 'Другое' };
  const FILTERS = [['bad', '🔴🟠 Проблемы'], ['all', 'Все'], ['none', '🔴 Нет денег'], ['part', '🟠 Частично'], ['paid', '🟢 Оплачено'], ['free', '⚪ Бесплатно'], ['noprice', 'Не по договору'], ['pending', '⏳ Ждут подтверждения']];
  const ERR = {
    bad_reason: 'Выберите причину.', need_comment: 'Для «Другое» напишите, почему бесплатно.', already_free: 'Уже отмечено бесплатной — снять может владелец или админ.',
    owner_or_admin_only: 'Это может только владелец или админ.', not_found: 'Аренда или платёж не найдены — обновите страницу.', no_section_access: 'Нет доступа.'
  };
  const PAGE = 40;

  function create(ctx) {
    const { api, esc } = ctx;
    const tr = (s, p) => window.trRu(s, p);
    const bkk = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
    const thisMonth = () => bkk(Date.now()).slice(0, 7);
    const prevMonth = (m) => { const [y, mo] = m.split('-').map(Number); return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`; };
    const st = { month: thisMonth(), data: null, loading: false, failed: false, filter: 'bad', freeFor: null, msg: null, more: false, busy: false, seq: 0 };
    const fmtNum = new Intl.NumberFormat(window.STAFF_LOCALE || 'ru-RU', { maximumFractionDigits: 0 });
    const fmtDate = new Intl.DateTimeFormat(window.STAFF_LOCALE || 'ru-RU', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short' });
    const baht = (n) => `${fmtNum.format(Math.round(n || 0))} ฿`;
    const day = (d) => (d ? fmtDate.format(new Date(`${d.slice(0, 10)}T12:00:00+07:00`)) : '—');
    const monthLabel = (m) => new Intl.DateTimeFormat(window.STAFF_LOCALE || 'ru-RU', { month: 'long', year: 'numeric', timeZone: 'Asia/Bangkok' }).format(new Date(`${m}-15T12:00:00+07:00`));
    const noOf = (r) => (r.num ? ctx.dealNo({ kind: 'rent', num: r.num }) : '');

    async function load() {
      const seq = ++st.seq;
      st.loading = true;
      ctx.rerender();
      try {
        const data = await api(`/finance/rent-recon?month=${st.month}`);
        if (seq !== st.seq) return;
        st.data = data;
        st.failed = false;
      } catch (err) {
        if (seq !== st.seq) return;
        st.failed = tr(ERR[err.code] || 'Не удалось загрузить сверку аренд.');
      }
      st.loading = false;
      ctx.rerender();
    }

    async function post(path, body, okText) {
      st.busy = true;
      ctx.rerender();
      try {
        await api(path, { body });
        st.msg = okText ? { kind: 'ok', text: okText } : null;
        st.freeFor = null;
      } catch (err) {
        st.msg = { kind: 'error', text: tr(ERR[err.code] || 'Не удалось сохранить.') };
      }
      st.busy = false;
      await load();
    }

    /* ------------------------------------------------------------ Вид */

    const shown = (r) => {
      switch (st.filter) {
        case 'bad': return r.status === 'none' || r.status === 'part';
        case 'all': return true;
        case 'noprice': return Boolean(r.expected.price);
        case 'pending': return Boolean(r.free && !r.free.approved);
        default: return r.status === st.filter;
      }
    };

    function expectedHtml(r) {
      const e = r.expected;
      const src = tr(SRC[e.src] || e.src);
      const note = e.price ? ` · <span class="fr-flag">⚠ ${esc(tr(PRICE[e.price]))}</span>` : '';
      const tariff = e.src === 'tariff' && e.days ? ` (${esc(tr('{n} дн. × {p}', { n: e.days, p: baht(e.perDay) }))})` : '';
      return `${e.thb == null ? '—' : esc(baht(e.thb))}<div class="muted jr-small">${esc(src)}${tariff}${note}${e.note ? ` · ${esc(e.note)}` : ''}</div>`;
    }

    function freeHtml(r) {
      const f = r.free;
      const form = st.freeFor === r.key ? `
        <form class="fr-free" data-fr-freeform="${esc(r.key)}">
          <select class="search" name="reason" required><option value="">${esc(tr('Почему бесплатно?'))}</option>
            ${(st.data.reasons || []).map((k) => `<option value="${k}">${esc(tr(REASON[k] || k))}</option>`).join('')}</select>
          <input class="search" name="comment" maxlength="300" placeholder="${esc(tr('Комментарий (кто, зачем)'))}">
          <button type="submit" class="btn btn--small btn--primary"${st.busy ? ' disabled' : ''}>${esc(tr('Сохранить'))}</button>
          <button type="button" class="btn btn--small" data-fr-freecancel>${esc(tr('Отмена'))}</button>
          ${st.data.boss ? '' : `<div class="muted jr-small">${esc(tr('Отметка ждёт подтверждения владельца или админа.'))}</div>`}
        </form>` : '';
      const btns = [
        r.canFree && st.freeFor !== r.key ? `<button type="button" class="btn btn--small" data-fr-free="${esc(r.key)}">⚪ ${esc(tr('Бесплатно…'))}</button>` : '',
        r.canApprove ? `<button type="button" class="btn btn--small btn--primary" data-fr-approve="${esc(r.key)}">✓ ${esc(tr('Подтвердить'))}</button>` : '',
        r.canRemove ? `<button type="button" class="btn btn--small" data-fr-remove="${esc(r.key)}">✖ ${esc(tr('Снять «Бесплатно»'))}</button>` : ''
      ].join('');
      const mark = f ? `<div class="jr-small">${f.approved ? '⚪' : '⏳'} ${esc(tr(REASON[f.reason] || f.reason))}${f.comment ? ` — ${esc(f.comment)}` : ''}
        <span class="muted">· ${esc(tr('отметил(а) {name}', { name: f.by }))}${f.approved ? (f.approvedBy && f.approvedBy !== f.by ? `, ${esc(tr('подтвердил(а) {name}', { name: f.approvedBy }))}` : '') : ` · ${esc(tr('ждёт подтверждения'))}`}</span></div>` : '';
      return `${mark}${btns ? `<div class="fr-btns">${btns}</div>` : ''}${form}`;
    }

    function rowHtml(r) {
      const [icon, label] = STATUS[r.status];
      const dates = `${day(r.fromDay)} — ${r.open ? `${day(r.until || r.toDay)} (${tr('идёт')})` : day(r.toDay)}`;
      const no = r.wsOnly ? `<span class="pill fr-ws">${esc(tr('только в Автопрокате'))}</span>`
        : `<button type="button" class="link" data-fr-deal="${r.id}">${esc(noOf(r) || tr('Аренда'))}</button>`;
      const diff = r.diff == null || r.status === 'free' ? '' : r.diff < 0 ? `<b class="fr-minus">−${esc(baht(-r.diff))}</b>` : r.diff > 0 ? `<span class="muted">+${esc(baht(r.diff))}</span>` : '';
      return `<li class="fr-row fr-row--${r.status}">
        <div class="fr-row__head"><span class="fr-st" title="${esc(tr(label))}">${icon}</span>
          <div class="fr-row__what"><b>${esc(r.model)} · ${esc(r.plate)}</b> ${no}
            <div class="muted jr-small">${esc(dates)}${r.client ? ` · ${esc(r.client)}` : ''}${r.contract ? ` · ${esc(tr('договор'))} ${esc(r.contract.number)}` : ''}</div></div></div>
        <div class="fr-row__money">
          <div><span class="muted jr-small">${esc(tr('Должны были'))}</span><div>${expectedHtml(r)}</div></div>
          <div><span class="muted jr-small">${esc(tr('Записано'))}</span><div>${esc(baht(r.received))}${r.links?.length ? ` <span class="muted jr-small">(${esc(tr('с привязанными'))})</span>` : ''}${r.fromWs ? `<div class="muted jr-small">${esc(tr('из кассы Автопроката'))}${r.fromWs < r.received ? `: ${esc(baht(r.fromWs))}` : ''}</div>` : ''}</div></div>
          <div><span class="muted jr-small">${esc(tr('Разница'))}</span><div>${diff || '—'}</div></div>
        </div>
        <div class="fr-row__label jr-small">${esc(tr(r.wsOnly && r.status === 'none' ? 'Есть только в Автопрокате: в портале нет ни аренды, ни денег' : label))}</div>
        ${freeHtml(r)}
      </li>`;
    }

    function looseHtml(d) {
      if (!d.loose.length) return '';
      const opts = d.rows.filter((r) => r.status !== 'free')
        .map((r) => `<option value="${esc(r.key)}">${esc(`${r.wsOnly ? '' : `${noOf(r)} · `}${r.plate} · ${day(r.fromDay)}–${day(r.toDay)}${r.client ? ` · ${r.client}` : ''}`)}</option>`).join('');
      const items = d.loose.map((p) => {
        const linked = p.linkedTo ? `<span class="jr-small">→ ${esc(p.linkedLabel ? `${p.linkedLabel.num ? ctx.dealNo({ kind: 'rent', num: p.linkedLabel.num }) : tr('Автопрокат')} · ${p.linkedLabel.plate}` : p.linkedTo)}</span>
          ${d.canLink ? `<button type="button" class="link" data-fr-unlink="${esc(p.key)}">${esc(tr('отвязать'))}</button>` : ''}` : '';
        const link = !p.linkedTo && d.canLink ? `<form class="fr-link" data-fr-link="${esc(p.key)}"><select class="search" name="rental" required><option value="">${esc(tr('К какой аренде?'))}</option>${opts}</select>
          <button type="submit" class="btn btn--small"${st.busy ? ' disabled' : ''}>${esc(tr('Привязать'))}</button></form>` : '';
        return `<li class="fr-loose"><div><b>${esc(baht(p.thb))}</b> · ${esc(day(p.at))} · ${esc(tr(p.src === 'group' ? 'отчёт группы' : 'касса портала'))}${p.who ? ` · ${esc(p.who)}` : ''}
          ${p.note ? `<div class="muted jr-small fr-note">${esc(p.note)}</div>` : ''}</div>${linked}${link}</li>`;
      }).join('');
      return `<h4>💸 ${esc(tr('Деньги без машины'))} (${d.totals.loose})</h4>
        <p class="muted jr-small">${esc(tr('Оплата аренды или брони без госномера — портал не знает, к какой аренде она относится. Привяжите её — сумма встанет в «Записано» этой аренды.'))}</p>
        <ul class="fr-list">${items}</ul>`;
    }

    function render() {
      const d = st.data;
      // Месяцы за год: три последних — кнопками, остальные — в списке
      const months = [thisMonth()];
      while (months.length < 13) months.push(prevMonth(months[months.length - 1]));
      const older = months.slice(3);
      const chips = months.slice(0, 3).map((m) => `<button type="button" class="chip" data-fr-month="${m}" aria-pressed="${st.month === m}">${esc(monthLabel(m))}</button>`).join('');
      const monthSel = `<select class="search fr-monthsel" data-fr-monthsel aria-label="${esc(tr('Другой месяц'))}"><option value="">${esc(tr('Другой месяц…'))}</option>
          ${older.map((m) => `<option value="${m}"${st.month === m ? ' selected' : ''}>${esc(monthLabel(m))}</option>`).join('')}</select>`;
      const intro = tr('Аренды месяца целиком — закрытые и текущие: сколько должны были по договору (иначе по отчёту группы, брони или тарифу) и сколько денег записано в портале и отчётах группы. Без залогов.');
      let body = `<div class="fr-months"><div class="chips">${chips}</div>${monthSel}</div>`;
      if (st.failed) body += `<div class="empty">${esc(st.failed)}</div>`;
      else if (!d) body += `<div class="empty">${esc(tr('Загружаем…'))}</div>`;
      else {
        const t = d.totals;
        const tile = (label, value, tone = '') => `<div class="stat fin-tile${tone ? ` fin-tile--${tone}` : ''}"><div class="stat__label">${esc(tr(label))}</div><div class="stat__value">${esc(value)}</div></div>`;
        const filters = FILTERS.map(([id, label]) => {
          const n = id === 'bad' ? t.none + t.part : id === 'all' ? t.rentals : id === 'noprice' ? t.noPrice : id === 'pending' ? t.pending : t[id];
          return `<button type="button" class="chip" data-fr-filter="${id}" aria-pressed="${st.filter === id}">${esc(tr(label))} ${n}</button>`;
        }).join('');
        const list = d.rows.filter(shown);
        const visible = st.more ? list : list.slice(0, PAGE);
        const early = d.moneySince && d.from && bkk(Date.parse(d.from)) < d.moneySince
          ? `<p class="md-status is-error" role="status">${esc(tr('Портал знает деньги с {day}. Оплату аренд раньше этого дня сверить не с чем.', { day: day(d.moneySince) }))}</p>` : '';
        body += `${early}<div class="stats fin-tiles">${tile('Аренд в месяце', fmtNum.format(t.rentals))}${tile('Должны были', baht(t.expected))}${tile('Записано', baht(t.received))}${tile('Не хватает', baht(t.missing), t.missing ? 'bad' : '')}</div>
          <div class="chips fr-filters">${filters}</div>
          ${st.msg ? `<p class="md-status is-${st.msg.kind === 'error' ? 'error' : 'ok'}" role="status">${esc(st.msg.text)}</p>` : ''}
          ${list.length ? `<ul class="fr-list">${visible.map(rowHtml).join('')}</ul>` : `<div class="empty">${esc(tr('Таких аренд в этом месяце нет.'))}</div>`}
          ${list.length > visible.length ? `<button type="button" class="link" data-fr-more>${esc(tr('Показать все: {n}', { n: list.length }))}</button>` : ''}
          ${looseHtml(d)}
          <p class="muted jr-small">${esc(tr('Аренды только в Автопрокате видны за последний год: портал забирает их у Автопроката раз в сутки, ночью (последние 20 дней — каждые 10 минут). Сумма по тарифу — по «Прайсу» на даты аренды.'))}${d.wsHistory?.at ? ` ${esc(tr('Год из Автопроката обновлён {when}.', { when: day(d.wsHistory.at) }))}` : ''}</p>`;
      }
      return `<section class="card fin-sec${st.loading ? ' fin--loading' : ''}" id="fin-rent"><h3>🔎 ${esc(tr('Сверка аренд'))}</h3><p class="muted jr-small">${esc(intro)}</p>${body}</section>`;
    }

    function onClick(event) {
      const el = event.target;
      if (!el.closest('#fin-rent')) return false;
      const month = el.closest('[data-fr-month]');
      if (month) { st.month = month.dataset.frMonth; st.msg = null; st.more = false; st.freeFor = null; load(); return true; }
      const filter = el.closest('[data-fr-filter]');
      if (filter) { st.filter = filter.dataset.frFilter; st.more = false; ctx.rerender(); return true; }
      if (el.closest('[data-fr-more]')) { st.more = true; ctx.rerender(); return true; }
      const deal = el.closest('[data-fr-deal]');
      if (deal) { ctx.openDeal(Number(deal.dataset.frDeal)); return true; }
      const free = el.closest('[data-fr-free]');
      if (free) { st.freeFor = free.dataset.frFree; st.msg = null; ctx.rerender(); return true; }
      if (el.closest('[data-fr-freecancel]')) { st.freeFor = null; ctx.rerender(); return true; }
      const approve = el.closest('[data-fr-approve]');
      if (approve) { post('/rent-free/approve', { key: approve.dataset.frApprove }, tr('✓ «Бесплатно» подтверждено.')); return true; }
      const remove = el.closest('[data-fr-remove]');
      if (remove) {
        if (!window.confirm(tr('Снять отметку «Бесплатно» с этой аренды?'))) return true;
        post('/rent-free/remove', { key: remove.dataset.frRemove }, tr('✓ Отметка снята.'));
        return true;
      }
      const unlink = el.closest('[data-fr-unlink]');
      if (unlink) { post('/rent-link', { payKey: unlink.dataset.frUnlink, rentalKey: null }, tr('✓ Платёж отвязан.')); return true; }
      return false;
    }

    /** Выбор старого месяца из списка */
    function onChange(event) {
      const sel = event.target.closest && event.target.closest('[data-fr-monthsel]');
      if (!sel || !sel.value) return false;
      st.month = sel.value; st.msg = null; st.more = false; st.freeFor = null;
      load();
      return true;
    }

    function onSubmit(event) {
      const form = event.target;
      if (!form.closest || !form.closest('#fin-rent')) return false;
      event.preventDefault();
      const f = new FormData(form);
      if (form.dataset.frFreeform) {
        post('/rent-free', { key: form.dataset.frFreeform, reason: f.get('reason'), comment: f.get('comment') || '' },
          st.data?.boss ? tr('✓ Аренда отмечена бесплатной.') : tr('✓ Отмечено — ждёт подтверждения владельца или админа.'));
        return true;
      }
      if (form.dataset.frLink) {
        post('/rent-link', { payKey: form.dataset.frLink, rentalKey: f.get('rental') }, tr('✓ Платёж привязан к аренде.'));
        return true;
      }
      return false;
    }

    return { load, render, onClick, onSubmit, onChange };
  }

  window.STAFF_FIN_RENT = { create };
})();
