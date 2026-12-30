/*
 * Вкладка «Кабинет» агента (и партнёра): свои ссылки с QR-кодами, свои заявки
 * и их путь (новая → взята → бронь → аренда), комиссия (начислено / выплачено /
 * к выплате), калькулятор аренды и цены для клиентов, форма «＋ Заявка». Админ и владелец открывают
 * кабинет любого источника из «Маркетинга» (просмотр) и выплачивают комиссию по сделкам —
 * тем же блоком «💰 Комиссия и выплаты», что в «Маркетинге» (agentmoney.js).
 * Тексты — i18n (cab.*).
 */
(function () {
  'use strict';

  const TYPES = ['scooter', 'motorcycle', 'car'];
  const TYPE_ICON = { scooter: '🛵', motorcycle: '🏍', car: '🚗' };
  const STAGES = ['new', 'taken', 'booked', 'rental'];
  const LINKS = ['site', 'tg', 'wa'];

  /* ------------------------------------------------------------ QR-код */

  function qrOf(text) {
    const qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    return qr;
  }

  function qrSvg(text) {
    try {
      return qrOf(text).createSvgTag({ cellSize: 6, margin: 4, scalable: true });
    } catch {
      return '';
    }
  }

  /** PNG для печати: 1024 px, белое поле вокруг */
  function downloadQr(text, name) {
    const qr = qrOf(text);
    const n = qr.getModuleCount();
    const margin = 4;
    const cell = Math.floor(1024 / (n + margin * 2));
    const size = cell * (n + margin * 2);
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const g = canvas.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, size, size);
    g.fillStyle = '#000';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) g.fillRect((c + margin) * cell, (r + margin) * cell, cell, cell);
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `${name}.png`;
    document.body.append(a);
    a.click();
    a.remove();
  }

  // Те же QR-коды — в «Маркетинге» (ссылки источника)
  window.JR_QR = { svg: qrSvg, download: downloadQr };

  function create(ctx) {
    const { api, t, esc } = ctx;
    const st = {
      data: null, failed: null, source: null, season: null, qr: null, msg: null, sending: false,
      form: { name: '', phone: '', type: '', model: '', from: '', to: '', comment: '' },
      // Приём наличных от агента: открытая форма (staffId) и её поля
      cashOpen: null, cash: { amount: '', currency: 'THB', kept: '', note: '' }, cashMsg: null,
      // Запрос выплаты комиссии агентом: поля формы (null — ещё не трогали: по умолчанию вся сумма) и ответ
      ask: { amount: null, payoutTo: null, note: '' }, askMsg: null, asking: false
    };
    // Ноль — «0 ฿», а не прочерк: «к выплате 0» — это ответ, а не «нет данных»
    const money = (n) => (Number(n) ? ctx.money(n) : '0 ฿');
    const dm = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : '?');
    const dmy = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '—');
    // Калькулятор — тот же, что в «Прайсе»: модель и даты → сумма по сезонам (без госномеров)
    const calc = window.STAFF_CALC.create(ctx, { key: 'cab', narrow: true, models: () => (st.data?.prices?.models || []).map((m) => m.model) });
    // «Что свободно на даты»: как на сайте, без номеров; в просмотре админом — ссылка этого агента, без брони
    const free = window.STAFF_FREE.create(ctx, {
      below: { label: () => t('cab.myRequests'), to: '#cab-reqs' },
      key: 'cab', canCopy: true, toCalc: (x) => calc.show(x),
      params: () => (st.source ? `cab=1&source=${encodeURIComponent(st.source)}` : 'cab=1')
    });
    // Просмотр админом: комиссия и «💸 Выплатить» по сделкам — тот же блок, что в «Маркетинге»
    const am = window.JR_AGENT_MONEY.create({
      api,
      refresh: () => ctx.rerender(),
      changed: () => load(),
      toFinance: () => { location.hash = 'finance'; }
    });
    const adminMoney = (d) => Boolean(d?.preview && d.canPay);

    /* ------------------------------------------------------------ Данные */

    /** source — id источника для просмотра (админ из «Маркетинга»), иначе свой кабинет */
    async function load(source = st.source) {
      st.source = source || null;
      try {
        const params = new URLSearchParams({ lang: ctx.lang() });
        if (st.source) params.set('source', st.source);
        st.data = await api(`/agent?${params}`);
        st.failed = null;
        if (adminMoney(st.data)) {
          if (am.id() !== st.data.source.id) am.open(st.data.source.id);
          else if (!am.busy()) am.reload();
        }
        const p = st.data.prices;
        if (p && (!st.season || !p.seasons.some((s) => String(s.id) === String(st.season)))) st.season = p.currentSeason ?? p.seasons[0]?.id ?? null;
      } catch (err) {
        st.failed = err.code === 'no_cabinet' ? t('cab.noCabinet') : t('cab.loadFailed');
      }
      ctx.rerender();
    }

    /* ------------------------------------------------------------ Экран */

    function render() {
      if (st.failed) return `<div class="cab"><div class="card empty">${esc(st.failed)}</div></div>`;
      const d = st.data;
      if (!d) return `<div class="cab"><div class="card empty">${esc(t('app.loading'))}</div></div>`;
      return `<div class="cab">
        ${renderHead(d)}
        ${renderStats(d)}
        ${free.html()}
        <div class="cab-grid">
          <div class="cab-col">
            ${d.payout ? renderPayout(d) : ''}
            ${renderRequests(d)}
            ${d.cash?.length ? renderCash(d) : ''}
            ${renderMoney(d)}
          </div>
          <div class="cab-col">
            ${renderLinks(d)}
            ${d.canRequest ? renderForm(d) : ''}
            ${d.prices?.models.length ? calc.html() : ''}
            ${renderPrices(d)}
          </div>
        </div>
      </div>`;
    }

    function renderHead(d) {
      const preview = d.preview ? `
        <div class="cab-preview" role="status">
          <span>👁 ${esc(t('cab.preview'))}${d.agents?.length ? ` · ${esc(d.agents.map((a) => a.name).join(', '))}` : ` · ${esc(t('cab.noAgents'))}`}</span>
          <button type="button" class="btn btn--small" data-cab-close>✕ ${esc(t('cab.close'))}</button>
        </div>` : '';
      const pct = d.commission.percent ? t('cab.percent', { n: d.commission.percent }) : t('cab.noPercent');
      return `${preview}
        <header class="cab-head">
          <h2>💼 ${esc(d.source.name)}</h2>
          <span class="pill cab-pct">${esc(pct)}</span>
        </header>`;
    }

    function renderStats(d) {
      const c = d.commission;
      const tile = (label, value, cls = '') => `<div class="card cab-stat ${cls}"><span>${esc(label)}</span><b>${esc(value)}</b></div>`;
      const p = d.payout;
      return `<div class="cab-stats">
        ${tile(t('cab.balance'), money(p ? p.accruedDue : c.balance), 'cab-stat--main')}
        ${tile(t('cab.pending'), money(p ? p.expected : c.pending))}
        ${tile(t('cab.accrued'), money(c.accrued))}
        ${d.payouts.length && !adminMoney(d) ? `<button type="button" class="card cab-stat cab-stat--go" data-cab-paid><span>${esc(t('cab.paid'))}</span><b>${esc(money(c.paid))} <span aria-hidden="true">▾</span></b></button>` : tile(t('cab.paid'), money(c.paid))}
        ${p?.debt > 0 ? tile(t('cab.po.debt'), money(p.debt), 'cab-stat--debt') : tile(t('cab.requests'), String(d.requests.length))}
        ${tile(t('cab.visits30'), String(d.visits.days30))}
      </div>`;
    }

    /** Что за бронь или аренда: «ADV 350 #1234 · 10.12–19.12» */
    const whatOf = (x) => [x.model || '', x.plates?.length ? `#${x.plates.join(', #')}` : '', `${dm(x.from)}–${dm(x.to)}`].filter(Boolean).join(' · ');

    /**
     * «💸 Выплата комиссии»: сколько можно запросить сейчас и из чего это складывается (начислено,
     * авансы по броням и арендам, долг), форма запроса для самого агента, открытый запрос, последние
     */
    function renderPayout(d) {
      const p = d.payout;
      const lines = [];
      if (p.accruedDue > 0) lines.push(`<li><span>${esc(t('cab.po.lineAccrued'))}</span><b>${esc(money(p.accruedDue))}</b></li>`);
      for (const x of p.items) {
        const extra = [t('cab.po.commission', { sum: money(x.commission) }), x.paid != null ? t('cab.po.clientPaid', { sum: money(x.paid) }) : '',
          x.advancePaid ? t('cab.po.advPaid', { sum: money(x.advancePaid) }) : ''].filter(Boolean).join(' · ');
        lines.push(`<li><span>${esc(whatOf(x))}<small>${esc(extra)}</small></span><b>${x.available ? esc(money(x.available)) : '—'}</b></li>`);
      }
      if (p.debt > 0) lines.push(`<li class="cab-po__debt"><span>${esc(t('cab.po.lineDebt'))}</span><b>−${esc(money(p.debt))}</b></li>`);
      const how = (r) => t(`cab.po.how.${r.state === 'cancelled' ? 'cancel' : r.doneHow || 'transfer'}`);
      const recent = p.recent.map((r) => `<li>${esc(dmy((r.doneAt || r.createdAt).slice(0, 10)))} · <b>${esc(money(r.state === 'done' ? r.doneAmount : r.amount))}</b> — ${esc(how(r))}</li>`).join('');
      let body = '';
      if (p.open) {
        body = `<div class="cab-po__open" role="status">
          <b>${esc(p.open.state === 'wait' ? t('cab.po.wait', { sum: money(p.open.amount), date: dm(p.open.waitUntil) }) : t('cab.po.open', { sum: money(p.open.amount), date: dmy(p.open.createdAt.slice(0, 10)) }))}</b>
          ${p.canAsk && p.open.state === 'open' ? `<button type="button" class="btn btn--small" data-cab-pocancel="${p.open.id}">${esc(t('cab.po.cancel'))}</button>` : ''}
        </div>`;
      } else if (p.canAsk && p.available > 0) {
        const f = st.ask;
        body = `<form class="cab-pay" data-cab-ask novalidate>
          <div class="cab-pay__grid">
            <label class="field"><span>${esc(t('cab.po.amount'))}</span><input class="search" name="amount" inputmode="numeric" value="${esc(f.amount ?? String(p.available))}"></label>
            <label class="field"><span>${esc(t('cab.po.to'))}</span><input class="search" name="payoutTo" maxlength="300" placeholder="${esc(t('cab.po.toPh'))}" value="${esc(f.payoutTo ?? p.payoutTo)}"></label>
            <label class="field cab-pay__wide"><span>${esc(t('cab.po.note'))}</span><input class="search" name="note" maxlength="300" value="${esc(f.note)}"></label>
          </div>
          <div class="cab-actions">
            <button type="submit" class="btn btn--primary btn--small"${st.asking ? ' disabled' : ''}>💸 ${esc(t('cab.po.ask'))}</button>
          </div>
          <p class="cab-tip">${esc(t('cab.po.askTip'))}</p>
        </form>`;
      } else if (p.canAsk) {
        body = `<p class="cab-muted">${esc(t(p.items.length || p.recent.length ? 'cab.po.nothingPaid' : 'cab.po.nothing'))}</p>`;
      }
      return `
        <section class="card cab-sec cab-po" aria-labelledby="cab-po">
          <h3 id="cab-po">💸 ${esc(t('cab.po.title'))}</h3>
          <p class="cab-po__avail">${esc(t('cab.po.available'))} <b>${esc(money(p.availableIgnoringOpen))}</b></p>
          ${lines.length ? `<ul class="cab-po__lines">${lines.join('')}</ul>` : ''}
          ${!p.canAdvance ? `<p class="cab-muted">${esc(t('cab.po.noAdvance'))}</p>` : ''}
          ${body}
          ${st.askMsg ? `<p class="cab-msg cab-msg--${st.askMsg.kind}" role="status">${esc(st.askMsg.text)}</p>` : ''}
          ${recent ? `<h4>${esc(t('cab.po.recent'))}</h4><ul class="cab-payouts">${recent}</ul>` : ''}
        </section>`;
    }

    function renderLinks(d) {
      const rows = LINKS.filter((k) => d.links[k]).map((k) => {
        const url = d.links[k];
        const open = st.qr === k;
        return `
          <li class="cab-link">
            <div class="cab-link__head"><b>${esc(t(`cab.link.${k}`))}</b></div>
            <input class="search cab-link__url" readonly value="${esc(url)}" aria-label="${esc(t(`cab.link.${k}`))}" data-cab-url>
            <div class="cab-link__btns">
              <button type="button" class="btn btn--small" data-cab-copy="${k}">${esc(t('cab.copy'))}</button>
              <button type="button" class="btn btn--small" data-cab-qr="${k}" aria-expanded="${open}">${esc(t(open ? 'cab.qrHide' : 'cab.qr'))}</button>
              <button type="button" class="btn btn--small" data-cab-qrdl="${k}">${esc(t('cab.qrDownload'))}</button>
            </div>
            ${open ? `<div class="cab-qr">${qrSvg(url)}</div>` : ''}
          </li>`;
      }).join('');
      return `
        <section class="card cab-sec" aria-labelledby="cab-links">
          <h3 id="cab-links">🔗 ${esc(t('cab.links'))}</h3>
          <p class="cab-tip">${esc(t('cab.linksTip'))}</p>
          <ul class="cab-links">${rows}</ul>
          <p class="cab-tip">${esc(t('cab.visits', { d30: d.visits.days30, total: d.visits.total }))}</p>
        </section>`;
    }

    function renderForm(d) {
      const f = st.form;
      const models = (d.prices?.models || []).filter((m) => !f.type || m.type === f.type).map((m) => `<option value="${esc(m.model)}"></option>`).join('');
      return `
        <section class="card cab-sec" aria-labelledby="cab-new">
          <h3 id="cab-new">＋ ${esc(t('cab.newRequest'))}</h3>
          <p class="cab-tip">${esc(t('cab.newTip'))}</p>
          <form class="cab-form" data-cab-form novalidate>
            <label class="field"><span>${esc(t('cab.f.name'))} *</span><input class="search" name="name" maxlength="80" autocomplete="off" value="${esc(f.name)}"></label>
            <label class="field"><span>${esc(t('cab.f.phone'))} *</span><input class="search" name="phone" inputmode="tel" maxlength="30" autocomplete="off" placeholder="+66 …" value="${esc(f.phone)}"></label>
            <label class="field"><span>${esc(t('cab.f.type'))}</span><select class="search" name="type">
              <option value="">—</option>
              ${TYPES.map((x) => `<option value="${x}"${f.type === x ? ' selected' : ''}>${TYPE_ICON[x]} ${esc(t(`type.${x}`))}</option>`).join('')}
            </select></label>
            <label class="field"><span>${esc(t('cab.f.model'))}</span><input class="search" name="model" list="cab-models" maxlength="80" autocomplete="off" value="${esc(f.model)}"></label>
            <datalist id="cab-models">${models}</datalist>
            <div class="cab-form__dates">
              <label class="field"><span>${esc(t('cab.f.from'))}</span><input class="search" type="date" name="from" min="${ctx.today()}" value="${esc(f.from)}"></label>
              <label class="field"><span>${esc(t('cab.f.to'))}</span><input class="search" type="date" name="to" min="${esc(f.from || ctx.today())}" value="${esc(f.to)}"></label>
            </div>
            <label class="field cab-form__wide"><span>${esc(t('cab.f.comment'))}</span><textarea class="search" name="comment" rows="3" maxlength="1000">${esc(f.comment)}</textarea></label>
            <div class="cab-form__wide cab-actions">
              <button type="submit" class="btn btn--primary" ${st.sending ? 'disabled' : ''}>${esc(t(st.sending ? 'cab.sending' : 'cab.send'))}</button>
              ${st.msg ? `<p class="cab-msg cab-msg--${st.msg.kind}" role="status">${esc(st.msg.text)}</p>` : ''}
            </div>
          </form>
        </section>`;
    }

    function stagePill(r) {
      const label = r.stage === 'taken' && r.takenBy ? t('cab.stage.takenBy', { name: r.takenBy }) : t(`cab.stage.${r.stage}`);
      return `<span class="pill cab-stage cab-stage--${r.stage}">${esc(label)}</span>`;
    }

    // Номер аренды или брони в портале: «А-0198» (по-русски) или «R-0198»
    const PFX = (window.STAFF_LANG || 'en') === 'ru' ? { rent: 'А', booking: 'Б' } : { rent: 'R', booking: 'B' };
    const dealNo = (kind, num) => (num ? `${PFX[kind]}-${String(num).padStart(4, '0')}` : '');
    const ORIGINS = ['self', 'link', 'owner', 'staff', 'report'];
    const originText = (o) => t(`cab.origin.${ORIGINS.includes(o) ? o : 'link'}`);
    const phoneText = (r) => (r.phone ? r.phone : r.phoneTail ? `•••• ${r.phoneTail}` : '');

    /** «Заявка #121 → Аренда А-0198» (и бронь, если она была, а аренды ещё нет) */
    function numbersOf(r) {
      const out = [t('cab.reqNo', { id: r.id })];
      const rents = r.rentals.map((x) => dealNo('rent', x.deal?.num)).filter(Boolean);
      const books = r.bookings.map((b) => dealNo('booking', b.num)).filter(Boolean);
      if (rents.length) out.push(...rents.map((no) => t('cab.rentNo', { no })));
      else if (books.length) out.push(...books.map((no) => t('cab.bookNo', { no })));
      return out.join(' → ');
    }

    function commissionPill(x) {
      const key = x.paid ? 'cab.accruedPaid' : x.accrued ? 'cab.accruedYes' : x.ended ? 'cab.accruedSoon' : 'cab.accruedWait';
      return `<span class="pill ${x.accrued ? 'cab-acc--yes' : 'cab-acc--wait'}">${esc(t(key))}</span>`;
    }

    function renderRequests(d) {
      const list = d.requests.map((r) => {
        const what = [r.vehicleType ? `${TYPE_ICON[r.vehicleType] || ''} ${t(`type.${r.vehicleType}`)}` : '', r.model].filter(Boolean).join(' · ');
        const dates = r.dateFrom ? `📅 ${dm(r.dateFrom)}–${dm(r.dateTo)}` : '';
        const steps = STAGES.map((s, i) => `<li class="${STAGES.indexOf(r.stage) >= i ? 'is-done' : ''}">${esc(t(`cab.stage.${s}`))}</li>`).join('');
        const rentals = r.rentals.map((x) => `
          <li>
            <span>${esc(x.model || '—')} · ${dm(x.from)}–${dm(x.to)}</span>
            <span>${esc(t('cab.rentalSum', { sum: money(x.sum) }))}</span>
            <b>${esc(t('cab.commissionOf', { sum: money(x.commission) }))}</b>
            ${commissionPill(x)}
          </li>`).join('');
        const phone = phoneText(r);
        return `
          <article class="card cab-req" data-cab-req="${r.id}">
            <header class="cab-req__head">
              <b>${esc(numbersOf(r))}</b>
              ${stagePill(r)}
            </header>
            <p class="cab-req__who">${esc(r.clientName || '—')}${phone ? ` · <span class="cab-muted">📞 ${esc(phone)}</span>` : ''}</p>
            <p class="cab-req__what">${esc([what, dates].filter(Boolean).join(' · ') || '—')}</p>
            <ol class="cab-steps" aria-label="${esc(t('cab.path'))}">${steps}</ol>
            ${rentals ? `<ul class="cab-rentals">${rentals}</ul>` : ''}
            <p class="cab-muted cab-req__at">${esc(t('cab.created', { at: ctx.dateTime(r.createdAt) }))} · ${esc(originText(r.origin))}
              <button type="button" class="link cab-req__more" data-cab-req="${r.id}" aria-label="${esc(t('cab.openReq', { id: r.id }))}">${esc(t('cab.more'))} ›</button></p>
          </article>`;
      }).join('');
      return `
        <section class="cab-sec cab-sec--plain" aria-labelledby="cab-reqs">
          <h3 class="section-title" id="cab-reqs">${esc(t('cab.myRequests'))}</h3>
          ${list ? `<div class="list">${list}</div>` : `<div class="card empty">${esc(t('cab.noRequests'))}</div>`}
        </section>`;
    }

    /* ------------------------------------------------ Окно заявки (подробности) */

    function reqDialog() {
      let dlg = document.getElementById('cab-req-dialog');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'cab-req-dialog';
        dlg.className = 'sheet cab-sheet';
        document.body.append(dlg);
        dlg.addEventListener('click', (event) => {
          if (event.target === dlg || event.target.closest('[data-cab-reqclose]')) dlg.close();
        });
      }
      return dlg;
    }

    const row = (label, value) => (value ? `<div class="cab-dl__row"><dt>${esc(label)}</dt><dd>${value}</dd></div>` : '');

    function reqDetailHtml(r) {
      const d = st.data;
      const vehicles = [...new Set([...r.rentals.map((x) => [x.model, x.plate ? `#${x.plate}` : ''].filter(Boolean).join(' ')),
        ...r.bookings.map((b) => [r.model, b.plate ? `#${b.plate}` : ''].filter(Boolean).join(' '))].filter(Boolean))];
      const phone = phoneText(r);
      const path = [
        row(t('cab.d.request'), esc(ctx.dateTime(r.createdAt))),
        ...r.bookings.map((b) => row(`${t('cab.d.booking')}${b.num ? ` ${dealNo('booking', b.num)}` : ''}`, esc(`${dm(b.from)}–${dm(b.to)}`))),
        ...r.rentals.flatMap((x) => [
          ...x.bookings.map((b) => row(t('cab.d.booking'), esc(dealNo('booking', b.num)))),
          row(`${t('cab.d.issued')}${x.deal?.num ? ` · ${dealNo('rent', x.deal.num)}` : ''}`, esc(x.issuedAt ? ctx.dateTime(x.issuedAt) : dmy(x.from))),
          x.returnedAt ? row(t('cab.d.returned'), esc(ctx.dateTime(x.returnedAt)))
            : row(t('cab.d.returnBy'), esc(dmy(x.until))),
          x.days ? row(t('cab.d.days'), esc(String(x.days))) : ''
        ])
      ].join('');
      const moneyRows = r.rentals.map((x) => `
        <div class="cab-dl__money">
          ${row(t('cab.d.rent'), esc(money(x.sum)))}
          ${x.extras ? row(t('cab.d.extras'), `${esc(money(x.extras))} <span class="cab-muted">· ${esc(t('cab.d.extrasNote'))}</span>`) : ''}
          ${row(t('cab.d.commission'), `<b>${esc(money(x.commission))}</b> ${commissionPill(x)}`)}
          ${x.ownShare != null ? `<p class="cab-muted">✏️ ${esc(t('cab.ownShare', { sum: money(x.ownShare) }))}</p>` : ''}
        </div>`).join('');
      const markText = r.mark ? `${esc(originText(r.mark.by))}${r.mark.at ? ` · ${esc(ctx.dateTime(r.mark.at))}` : ''}` : '';
      return `
        <div class="sheet__body cab-detail">
          <div class="sheet__head">
            <div><p class="cab-muted">${esc(t('cab.d.title'))}</p><h2>${esc(numbersOf(r))}</h2></div>
            <button type="button" class="btn btn--small" data-cab-reqclose aria-label="${esc(t('cab.close'))}">✕</button>
          </div>
          <dl class="cab-dl">
            ${row(t('cab.d.client'), esc(r.clientName || '—'))}
            ${row(t('cab.d.phone'), phone ? esc(phone) : '')}
            ${!r.phone && r.phoneTail ? `<p class="cab-muted cab-dl__note">${esc(t('cab.d.phoneHidden'))}</p>` : ''}
            ${row(t('cab.d.vehicle'), esc(vehicles.join(', ') || r.model || '—'))}
            ${row(t('cab.d.origin'), esc(originText(r.origin)))}
            ${r.mark && r.mark.by !== r.origin ? row(t('cab.d.marked'), markText) : ''}
          </dl>
          <h3 class="cab-detail__h">${esc(t('cab.d.path'))}</h3>
          <dl class="cab-dl">${path}</dl>
          ${moneyRows ? `<h3 class="cab-detail__h">${esc(t('cab.d.money'))}</h3><dl class="cab-dl">${moneyRows}</dl>` : ''}
          ${d.commission.percent ? `<p class="cab-muted">${esc(t('cab.d.base', { n: d.commission.percent }))}</p>` : ''}
        </div>`;
    }

    function openRequest(id) {
      const r = st.data?.requests.find((x) => x.id === id);
      if (!r) return;
      const dlg = reqDialog();
      dlg.innerHTML = reqDetailHtml(r);
      if (!dlg.open) dlg.showModal();
    }

    function renderMoney(d) {
      // Админ смотрит кабинет: вместо списка агента — сделки с «💸 Выплатить» (выплата всегда по сделке)
      if (adminMoney(d)) {
        return `
        <section class="card cab-sec cab-am" aria-labelledby="cab-money">
          <h3 id="cab-money">${esc(am.title())}</h3>
          <p class="cab-tip">${esc(am.tip())}</p>
          ${am.body()}
        </section>`;
      }
      const acc = d.accruals.map((a) => `
        <tr><td>${dm(a.from)}–${dm(a.to)}</td><td>${esc(a.model || '—')}</td><td class="num">${esc(money(a.sum))}</td><td class="num cab-pctcol">${a.ownShare != null ? `<span title="${esc(t('cab.ownShare', { sum: money(a.ownShare) }))}">✏️</span>` : `${a.percent}%`}</td><td class="num"><b>${esc(money(a.amount))}</b></td></tr>`).join('');
      const pays = d.payouts.map((p) => `
        <li>
          <b>${esc(money(p.amount))}</b> · ${esc(dmy(p.date))}${p.method ? ` · ${esc(METHOD[p.method] ? t(METHOD[p.method]) : p.method)}` : ''}${p.advance ? ` · <span class="pill">${esc(t('cab.po.advance'))}</span>` : ''}${p.note ? ` · ${esc(p.note)}` : ''}
        </li>`).join('');
      return `
        <section class="card cab-sec" aria-labelledby="cab-money">
          <h3 id="cab-money">💰 ${esc(t('cab.money'))}</h3>
          <p class="cab-tip">${esc(t('cab.moneyTip'))}</p>
          <h4>${esc(t('cab.accruals'))}</h4>
          ${acc ? `<div class="cab-table"><table><thead><tr><th>${esc(t('cab.th.dates'))}</th><th>${esc(t('cab.th.model'))}</th><th class="num">${esc(t('cab.th.sum'))}</th><th class="num cab-pctcol">%</th><th class="num">${esc(t('cab.th.commission'))}</th></tr></thead><tbody>${acc}</tbody></table></div>`
            : `<p class="cab-muted">${esc(t('cab.noAccruals'))}</p>`}
          <h4 data-cab-paylist tabindex="-1">${esc(t('cab.payouts'))}</h4>
          ${pays ? `<ul class="cab-payouts">${pays}</ul>` : `<p class="cab-muted">${esc(t('cab.noPayouts'))}</p>`}
        </section>`;
    }

    // Способ выплаты словами (старые выплаты — как записали)
    const METHOD = { kept_cash: 'cab.keptCash', debt_return: 'cab.m.debt', transfer: 'cab.m.transfer', cash: 'cab.m.cash', card: 'cab.m.card' };

    /** Сумма в валюте: баты — как везде, остальные — «100 USD» */
    const cur = (v, c) => (c === 'THB' ? money(v) : `${new Intl.NumberFormat('en-US').format(v)} ${c}`);
    const curList = (obj) => Object.entries(obj || {}).map(([c, v]) => cur(v, c)).join(' · ') || '0 ฿';

    /** «💵 Наличные на руках»: агент вне офиса принимает деньги у клиентов, комиссию оставляет себе */
    function renderCash(d) {
      const cards = d.cash.map((a) => {
        const open = d.canAcceptCash && st.cashOpen === a.staffId;
        const f = st.cash;
        const list = a.handovers.slice(0, 6).map((h) => `
          <li>${esc(dmy(h.at.slice(0, 10)))} · ${h.amount ? `${esc(t('cab.cash.handed'))} <b>${esc(cur(h.amount, h.currency))}</b>` : ''}${h.amount && h.kept ? ' · ' : ''}${h.kept ? `${esc(t('cab.cash.keptOne'))} <b>${esc(money(h.kept))}</b>` : ''}${h.debt ? ` (${esc(t('cab.cash.debtOne', { sum: money(h.debt) }))})` : ''}${h.note ? ` · ${esc(h.note)}` : ''}${h.by ? ` <span class="cab-muted">· ${esc(t('cab.cash.by', { name: h.by }))}</span>` : ''}
            ${d.canAcceptCash ? `<button type="button" class="link cab-danger" data-cab-cashdel="${h.id}">${esc(t('cab.payDelete'))}</button>` : ''}</li>`).join('');
        const form = open ? `
          <form class="cab-pay" data-cab-cash="${a.staffId}" novalidate>
            <h4>${esc(t('cab.cash.acceptTitle'))}</h4>
            <div class="cab-pay__grid">
              <label class="field"><span>${esc(t('cab.cash.amount'))}</span><input class="search" name="amount" inputmode="decimal" value="${esc(f.amount)}"></label>
              <label class="field"><span>${esc(t('cab.cash.currency'))}</span><select class="search" name="currency">${['THB', 'USD', 'EUR', 'RUB'].map((c) => `<option value="${c}"${f.currency === c ? ' selected' : ''}>${c}</option>`).join('')}</select></label>
              ${f.currency === 'THB' ? `<label class="field"><span>${esc(t('cab.cash.kept'))}</span><input class="search" name="kept" inputmode="decimal" value="${esc(f.kept)}"></label>` : ''}
              <label class="field"><span>${esc(t('cab.p.note'))}</span><input class="search" name="note" maxlength="300" value="${esc(f.note)}"></label>
            </div>
            <p class="cab-tip">${esc(t('cab.cash.acceptTip', { due: money(a.commissionDue) }))}</p>
            <div class="cab-actions">
              <button type="submit" class="btn btn--primary btn--small">${esc(t('cab.cash.save'))}</button>
              <button type="button" class="btn btn--small" data-cab-cashcancel>${esc(t('cab.cash.cancel'))}</button>
            </div>
          </form>` : '';
        return `
          <div class="cab-cash">
            ${d.preview ? `<h4>${esc(a.name)}</h4>` : ''}
            <div class="cab-cash__tiles">
              <div class="card cab-stat"><span>${esc(t('cab.cash.onHand'))}</span><b>${esc(curList(a.onHand))}</b></div>
              <div class="card cab-stat"><span>${esc(t('cab.cash.due'))}</span><b>${esc(money(a.commissionDue))}</b></div>
              ${a.debt > 0 ? `<div class="card cab-stat cab-stat--debt"><span>${esc(t('cab.po.debt'))}</span><b>${esc(money(a.debt))}</b></div>`
                : `<div class="card cab-stat"><span>${esc(t('cab.cash.keep'))}</span><b>${esc(money(a.keep))}</b></div>`}
              <div class="card cab-stat cab-stat--main"><span>${esc(t('cab.cash.toOffice'))}</span><b>${esc(curList(a.toOffice))}</b></div>
            </div>
            ${a.lastHandover ? `<p class="cab-muted">${esc(t('cab.cash.last', { at: dmy(a.lastHandover.slice(0, 10)) }))}</p>` : ''}
            ${list ? `<ul class="cab-payouts">${list}</ul>` : ''}
            ${d.canAcceptCash && !open ? `<button type="button" class="btn btn--small" data-cab-cashopen="${a.staffId}">💵 ${esc(t('cab.cash.accept'))}</button>` : ''}
            ${form}
          </div>`;
      }).join('');
      return `
        <section class="card cab-sec" aria-labelledby="cab-cash">
          <h3 id="cab-cash">💵 ${esc(t('cab.cash.title'))}</h3>
          <p class="cab-tip">${esc(t('cab.cash.tip'))}</p>
          ${cards}
          ${st.cashMsg ? `<p class="cab-msg cab-msg--${st.cashMsg.kind}" role="status">${esc(st.cashMsg.text)}</p>` : ''}
        </section>`;
    }

    function renderPrices(d) {
      const p = d.prices;
      if (!p || !p.models.length) return '';
      const season = p.seasons.find((s) => String(s.id) === String(st.season)) || p.seasons[0];
      const chips = p.seasons.map((s) => `<button type="button" class="chip" data-cab-season="${s.id}" aria-pressed="${s.id === season.id}">
        <span class="cab-dot" style="background:${esc(s.color || '#888')}"></span>${esc(ctx.seasonName(s.name))}${s.id === p.currentSeason ? ` · ${esc(t('cab.now'))}` : ''}</button>`).join('');
      const periods = season.periods.map((x) => `${x.from.slice(3)}.${x.from.slice(0, 2)}–${x.to.slice(3)}.${x.to.slice(0, 2)}`).join(', ');
      const rows = TYPES.map((type) => {
        const list = p.models.filter((m) => (m.type || 'car') === type && m.rates[season.id]);
        if (!list.length) return '';
        return `<tr class="cab-prices__type"><th colspan="${p.tiers.length + 2}">${TYPE_ICON[type]} ${esc(t(`types.${type}`))}</th></tr>` + list.map((m) => {
          const r = m.rates[season.id];
          return `<tr><th scope="row">${esc(m.model)}</th>${r.tiers.map((v) => `<td class="num">${v ? esc(money(v)) : '—'}</td>`).join('')}<td class="num">${r.deposit ? esc(money(r.deposit)) : '—'}</td></tr>`;
        }).join('');
      }).join('');
      return `
        <section class="card cab-sec" aria-labelledby="cab-prices">
          <h3 id="cab-prices">🏷 ${esc(t('cab.prices'))}</h3>
          <div class="chips cab-seasons">${chips}</div>
          <p class="cab-tip">${esc(t('cab.pricesTip', { periods }))}</p>
          <div class="cab-table"><table class="cab-prices">
            <thead><tr><th>${esc(t('cab.th.model'))}</th>${p.tiers.map((x) => `<th class="num">${esc(x)} ${esc(t('unit.d'))}</th>`).join('')}<th class="num">${esc(t('cab.th.deposit'))}</th></tr></thead>
            <tbody>${rows}</tbody>
          </table></div>
        </section>`;
    }

    /* ------------------------------------------------------- Действия */

    const ERR = {
      name_required: 'cab.err.name', invalid_phone: 'cab.err.phone', invalid_dates: 'cab.err.dates', date_past: 'cab.err.past',
      date_order: 'cab.err.order', too_long: 'cab.err.long', message_required: 'cab.err.empty', too_many_requests: 'cab.err.many'
    };

    async function send() {
      st.sending = true;
      st.msg = null;
      ctx.rerender();
      try {
        const { id } = await api(`/agent/request`, { body: { ...st.form } });
        st.form = { name: '', phone: '', type: '', model: '', from: '', to: '', comment: '' };
        st.msg = { kind: 'ok', text: t('cab.sent', { id }) };
        st.sending = false;
        await load();
        return;
      } catch (err) {
        st.msg = { kind: 'error', text: t(ERR[err.code] || 'cab.err.failed') };
      }
      st.sending = false;
      ctx.rerender();
    }

    const ASK_ERR = { payout_open: 'cab.po.err.open', above_available: 'cab.po.err.above', bad_amount: 'cab.err.amount', no_cabinet: 'cab.noCabinet' };

    async function askPayout() {
      const p = st.data.payout;
      st.asking = true;
      st.askMsg = null;
      ctx.rerender();
      try {
        await api('/agent/payout/request', { body: { amount: st.ask.amount ?? String(p.available), payoutTo: st.ask.payoutTo ?? p.payoutTo, note: st.ask.note } });
        st.ask = { amount: null, payoutTo: null, note: '' };
        st.askMsg = { kind: 'ok', text: t('cab.po.sent') };
        await load();
      } catch (err) {
        st.askMsg = { kind: 'error', text: t(ASK_ERR[err.code] || 'cab.err.failed') };
      }
      st.asking = false;
      ctx.rerender();
    }

    async function cancelAsk(id) {
      if (!window.confirm(t('cab.po.cancelConfirm'))) return;
      try {
        await api('/agent/payout/cancel', { body: { id } });
        st.askMsg = null;
        await load();
      } catch {
        st.askMsg = { kind: 'error', text: t('cab.err.failed') };
        ctx.rerender();
      }
    }

    const CASH_ERR = { bad_amount: 'cab.err.amount', kept_above_commission: 'cab.cash.errKept', no_cabinet: 'cab.noCabinet', unknown_agent: 'cab.cash.errAgent' };

    /** Открыть форму: по умолчанию «сдаёт всё, что должен офису», комиссию оставляет себе */
    function openCash(staffId) {
      const a = st.data.cash.find((x) => x.staffId === staffId);
      st.cashOpen = staffId;
      st.cashMsg = null;
      st.cash = { amount: a?.toOffice?.THB ? String(a.toOffice.THB) : '', currency: 'THB', kept: a?.keep ? String(a.keep) : '', note: '' };
      ctx.rerender();
    }

    async function saveCash(staffId) {
      try {
        await api('/agent/cash/handover', { body: { staffId, ...st.cash } });
        st.cashOpen = null;
        st.cashMsg = { kind: 'ok', text: t('cab.cash.saved') };
        await load();
      } catch (err) {
        st.cashMsg = { kind: 'error', text: t(CASH_ERR[err.code] || 'cab.err.failed') };
        ctx.rerender();
      }
    }

    async function deleteCash(id) {
      if (!window.confirm(t('cab.cash.deleteConfirm'))) return;
      try {
        await api('/agent/cash/delete', { body: { id } });
        await load();
      } catch {
        st.cashMsg = { kind: 'error', text: t('cab.err.failed') };
        ctx.rerender();
      }
    }

    async function copy(k, button) {
      const url = st.data.links[k];
      try {
        await navigator.clipboard.writeText(url);
      } catch {
        const input = button.closest('.cab-link')?.querySelector('[data-cab-url]');
        input?.select();
        document.execCommand?.('copy');
      }
      button.textContent = t('cab.copied');
      setTimeout(() => { if (button.isConnected) button.textContent = t('cab.copy'); }, 1500);
    }

    /* ------------------------------------------------------- События */

    function onClick(event) {
      if (free.onClick(event) || calc.onClick(event)) return true;
      if (adminMoney(st.data) && event.target.closest('.cab') && am.onClick(event.target)) return true;
      // «Выплачено» — к списку выплат: когда, сколько и как
      if (event.target.closest('[data-cab-paid]')) {
        const head = document.querySelector('[data-cab-paylist]');
        head?.scrollIntoView({ block: 'center' });
        head?.focus({ preventScroll: true });
        head?.nextElementSibling?.classList.remove('is-found');
        requestAnimationFrame(() => head?.nextElementSibling?.classList.add('is-found'));
        return true;
      }
      const req = event.target.closest('[data-cab-req]');
      if (req && (req.matches('button') || !event.target.closest('a, button, input, select, textarea'))) { openRequest(Number(req.dataset.cabReq)); return true; }
      const el = event.target.closest('[data-cab-copy], [data-cab-qr], [data-cab-qrdl], [data-cab-season], [data-cab-close], [data-cab-url], [data-cab-cashopen], [data-cab-cashcancel], [data-cab-cashdel], [data-cab-pocancel]');
      if (!el) return false;
      const d = el.dataset;
      if ('cabUrl' in d) { el.select(); return true; }
      if (d.cabCopy) { copy(d.cabCopy, el); return true; }
      if (d.cabQrdl) { downloadQr(st.data.links[d.cabQrdl], `qr-${st.data.source.short || st.data.source.code}-${d.cabQrdl}`); return true; }
      if (d.cabPocancel) { cancelAsk(Number(d.cabPocancel)); return true; }
      if (d.cabCashopen) { openCash(Number(d.cabCashopen)); return true; }
      if (d.cabCashdel) { deleteCash(Number(d.cabCashdel)); return true; }
      if ('cabCashcancel' in d) { st.cashOpen = null; st.cashMsg = null; ctx.rerender(); return true; }
      if ('cabClose' in d) { ctx.closePreview(); return true; }
      if (d.cabQr) st.qr = st.qr === d.cabQr ? null : d.cabQr;
      if (d.cabSeason) st.season = d.cabSeason;
      ctx.rerender();
      return true;
    }

    function onInput(event) {
      if (free.onInput(event) || calc.onInput(event)) return true;
      const el = event.target;
      const form = el.closest('[data-cab-form], [data-cab-cash], [data-cab-ask]');
      if (!form || !el.name) return false;
      (form.matches('[data-cab-form]') ? st.form : form.matches('[data-cab-cash]') ? st.cash : st.ask)[el.name] = el.value;
      return true;
    }

    function onChange(event) {
      if (free.onChange(event) || calc.onChange(event)) return true;
      const el = event.target;
      if (adminMoney(st.data) && am.onChange(el)) return true;
      // Валюта не баты — поле «оставил себе» прячется: комиссия только в батах
      if (el.closest('[data-cab-cash]') && el.name) {
        st.cash[el.name] = el.value;
        if (el.name === 'currency') { if (el.value !== 'THB') st.cash.kept = ''; ctx.rerender(); }
        return true;
      }
      if (!el.closest('[data-cab-form]') || !el.name) return false;
      st.form[el.name] = el.value;
      // Тип сменили — подсказки моделей и «по» для дат обновляем
      if (el.name === 'type' || el.name === 'from') {
        if (el.name === 'from' && st.form.to && st.form.to <= st.form.from) st.form.to = '';
        ctx.rerender();
      }
      return true;
    }

    function onSubmit(event) {
      const amForm = event.target.closest?.('[data-am-pay]');
      if (amForm && adminMoney(st.data)) { event.preventDefault(); am.onSubmit(amForm); return true; }
      const form = event.target.closest('[data-cab-form], [data-cab-cash], [data-cab-ask]');
      if (!form) return false;
      event.preventDefault();
      if (form.matches('[data-cab-ask]')) { if (!st.asking) askPayout(); }
      else if (form.matches('[data-cab-cash]')) saveCash(Number(form.dataset.cabCash));
      else if (!st.sending) send();
      return true;
    }

    /** Фоновое обновление не трогает вкладку, пока заполняют форму */
    function canRefresh() {
      return !document.activeElement?.closest?.('.cab input, .cab textarea, .cab select') && !st.sending && !st.asking && !am.busy();
    }

    return { load, render, onClick, onInput, onChange, onSubmit, canRefresh, previewSource: () => st.source };
  }

  window.STAFF_CABINET = { create };
})();
