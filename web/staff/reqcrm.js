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

  // «b2b» — колонка «🏢 B2B»: предложения о сотрудничестве (заявка открыта, но не клиентская)
  const STAGES = ['new', 'work', 'b2b', 'booked', 'confirmed', 'rent', 'done', 'lost'];
  const FLOW = ['new', 'work', 'booked', 'confirmed', 'rent', 'done'];
  const LOST = ['expensive', 'no_vehicle', 'no_answer', 'changed_mind', 'no_show', 'other'];
  const OLD_MS = 14 * 86400000;
  // site — заявка с сайта, где клиент оставил только телефон (переписки нет): 📞
  // Канал заявки: настоящие значки WhatsApp и Telegram (logos.js), сайт и агент — как были
  const CH = { get whatsapp() { return window.ChLogo.wa(15); }, get telegram() { return window.ChLogo.tg(15); }, site: '📞', agent: '🤝' };

  /** Новый ключ: после смены порядка по умолчанию на «Свежие» все начинают с него */
  const SORT_KEY = 'jr_req_sort2';
  function savedSort() {
    try { const v = localStorage.getItem(SORT_KEY); return ['num', 'fresh'].includes(v) ? v : 'fresh'; } catch { return 'fresh'; }
  }

  function create(ctx) {
    const { api, t, esc } = ctx;
    const st = { mode: null, id: null, stage: null, preview: null, options: null, msg: null, busy: false, drag: null, showOld: false, tile: null, q: '', sort: savedSort() };
    const reqById = (id) => ctx.requests().find((r) => r.id === Number(id)) || null;
    const dm = (iso) => (iso ? ctx.shortDate(iso) : '—');
    const stageName = (s) => t(`rq.stage.${s}`);

    /* ---------------------------------------------------- В карточке */

    function stagePill(r) {
      return `<span class="pill rq-pill rq-pill--${r.stage}">${esc(stageName(r.stage))}</span>`;
    }

    /** Полоска этапов: пройденные — цветом; отказ — красной меткой */
    function pipeline(r) {
      if (r.kind === 'question' || r.stage === 'b2b') return '';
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
        const x = b.extras;
        if (x) {
          const dep = x.deposit ? (!x.depositCur || x.depositCur === 'THB' ? ctx.money(x.deposit) : x.depositCur === 'RUB' ? `${x.deposit} ₽` : `${{ USD: '$', EUR: '€' }[x.depositCur] || ''}${x.deposit}`) : '';
          // Есть «🧮 Расчёт» — залог и цены доставки там, тут только как заплатит клиент
          const pay = [dep && !b.calc ? t('rq.bkDeposit', { sum: dep }) : '', x.deliveryFee && !b.calc ? t('rq.bkDelivery', { sum: ctx.money(x.deliveryFee) }) : '', x.returnFee && !b.calc ? t('rq.bkReturn', { sum: ctx.money(x.returnFee) }) : '',
            x.clientPay ? t('rq.bkPay', { how: t(`op.cpay.${x.clientPay}`) }) : ''].filter(Boolean).join(' · ');
          if (pay) lines.push(`💵 ${esc(pay)}`);
          const more = [x.handover === 'pickup' ? `🏢 ${esc(t('op.handover.pickup').replace(/^🏢\s*/, ''))}` : '', x.address ? `📍 ${esc(x.address)}` : '', x.time ? `🕒 ${esc(x.time)}` : '', x.helmets ? `🪖 ${esc(t('rq.helmets', { n: x.helmets }))}` : '',
            x.childSeat ? `👶 ${esc(t('rq.childSeat', { n: x.childSeat }))}` : ''].filter(Boolean).join(' · ');
          if (more) lines.push(more);
        }
        if (b.calc && ctx.bookCalc) lines.push(ctx.bookCalc(b.calc));
      } else if (b?.state === 'cancelled') lines.push(`<span class="muted">🚫 ${esc(t('rq.bookingCancelled', { vehicle: b.vehicle || '' }))}</span>`);
      // Привязанную бронь отменили: заявка снова «В работе» (или «Отказ», если клиент пропал / отказался)
      if (d.linkGone && !d.linked) {
        const gw = [[d.linkGone.vehicle, d.linkGone.plate ? `#${d.linkGone.plate}` : ''].filter(Boolean).join(' '),
          d.linkGone.code && d.linkGone.code !== 'deleted' ? t(`ops.cx.${d.linkGone.code}`) : d.linkGone.code === 'deleted' ? t('rq.cancelDeleted') : '',
          d.linkGone.reason || ''].filter(Boolean).join(' · ');
        lines.push(`<span class="muted">🚫 ${esc(t('rq.linkCancelled'))}${gw ? ` (${esc(gw)})` : ''}</span>`);
      }
      // ⛔ Вариант заняли: последнюю свободную машину модели на даты заявки забронировали — что заняло, похожие
      // свободные варианты (и комбо) и «📨 Предложить клиенту»: готовый текст в строке ввода переписки
      if (d.snatched) lines.push(snatchedHtml(r, d.snatched));
      // Другие открытые заявки на эту модель и даты: только подсказка — машину держит бронь, не заявка
      if (r.others?.length && !['rent', 'done', 'lost'].includes(r.stage)) {
        const list = r.others.map((o) => `#${o.id}${o.leader ? ` (${o.leader})` : ` (${t('rq.others.free')})`}`).join(', ');
        lines.push(`<span class="muted">ℹ ${esc(t('rq.others', { list }))}</span>`);
      }
      // Бронь или аренда, оформленная не из заявки (отчёт группы или портал) и привязанная к ней
      const l = d.linked;
      if (l) {
        const how = t(`rq.linkHow.${l.how || 'manual'}`, { by: l.by || '—' });
        lines.push(`🔗 <b>${esc(l.vehicle || '—')}</b>${l.plate ? ` (${esc(l.plate)})` : ''} · ${esc(dm(l.from))}–${esc(dm(l.to))} · ${esc(t(`rq.kind.${l.kind}`))}
          · <span class="muted">${esc(t(`rq.src.${String(l.ref).startsWith('group:') ? 'group' : String(l.ref).startsWith('ws:') ? 'ws' : 'portal'}`))}, ${esc(how)}</span>${r.actions?.move ? ` <button type="button" class="link" data-rq-unlink="${r.id}" data-ref="${esc(l.ref)}">${esc(t('rq.unlink'))}</button>` : ''}`);
      }
      if (d.swap) lines.push(`🔁 ${esc(t('rq.swap', d.swap))}`);
      // Совпало только имя — «это бронь по этой заявке?» (портал сам не привязывает)
      for (const a of d.asks || []) {
        lines.push(`<div class="rq-ask">🔗 ${esc(t('rq.ask', { kind: t(`rq.kind.${a.kind}`) }))} <b>${esc(a.vehicle || '—')}</b>${a.plate ? ` (${esc(a.plate)})` : ''} · ${esc(dm(a.from))}–${esc(dm(a.to))}${a.client ? ` · ${esc(a.client)}` : ''}
          <span class="muted">(${esc(t('rq.askWhy'))})</span>${r.actions?.move ? `<span class="rq-ask__btns"><button type="button" class="btn btn--small btn--primary" data-rq-ask="yes" data-id="${r.id}" data-ref="${esc(a.ref)}">${esc(t('rq.askYes'))}</button>
          <button type="button" class="btn btn--small" data-rq-ask="no" data-id="${r.id}" data-ref="${esc(a.ref)}">${esc(t('rq.askNo'))}</button></span>` : ''}</div>`);
      }
      if (d.unlinked) lines.push(`<div class="rq-unlinked">⚠ ${esc(t('rq.unlinked', { stage: stageName(r.stage) }))}${r.actions?.move ? ` <button type="button" class="btn btn--small" data-rq-link="${r.id}">🔗 ${esc(t('rq.linkBtn'))}</button>` : ''}</div>`);
      if (d.confirmed) lines.push(`✅ ${esc(t('rq.confirmedBy', { time: ctx.dateTime(d.confirmed.at), name: d.confirmed.by || '—' }))}`);
      if (d.contract) lines.push(`📄 <button type="button" class="link" data-rq-contract="${d.contract.id}">${esc(t('rq.contract', { number: d.contract.number }))}</button>${d.issue?.kind === 'rent' ? ` · ${esc(t(d.issue.active ? 'rq.issued' : 'rq.returned'))}` : ''}`);
      if (d.lost) lines.push(`✖ ${esc(t('rq.lostLine', { reason: t(`rq.lost.${d.lost.reason}`) }))}${d.lost.note ? ` — ${esc(d.lost.note)}` : ''}`);
      if (d.manual && r.stage !== 'lost') lines.push(`<span class="muted">${esc(t('rq.manualBy', { name: d.manualBy || '—' }))}</span>`);
      return lines.length ? `<div class="rq-deal">${lines.map((l) => `<div>${l}</div>`).join('')}</div>` : '';
    }

    function snatchedHtml(r, sn) {
      const by = [sn.by?.no ? `${t(`rq.sn.kind.${sn.by.kind === 'rent' ? 'rent' : 'booking'}`)}-${String(sn.by.no).padStart(4, '0')}` : '', sn.by?.name ? `(${sn.by.name})` : ''].filter(Boolean).join(' ');
      const head = t('rq.sn.head', { model: sn.model || r.model || '', plate: sn.plate || '', by: by || '—' });
      const alt = (a) => `<li>${esc(a.model)}${a.perDay || a.fromPerDay ? ` — ${esc(t(a.perDay ? 'rq.sn.perDay' : 'rq.sn.fromPerDay', { sum: ctx.money(a.perDay || a.fromPerDay) }))}` : ''}${a.total ? ` · ${esc(t('rq.sn.total', { sum: ctx.money(a.total) }))}` : ''}</li>`;
      const combo = sn.combo ? `<li>🔁 ${esc(t('rq.sn.combo', { parts: sn.combo.segments.map((x) => `${x.model} ${dm(x.from)}–${dm(x.to)}`).join(' → ') }))}${sn.combo.total ? ` · ${esc(t('rq.sn.total', { sum: ctx.money(sn.combo.total) }))}` : ''}</li>` : '';
      const list = sn.alts.length || combo ? `<div class="muted jr-small">${esc(t('rq.sn.alts'))}</div><ul class="rq-sn__alts">${sn.alts.map(alt).join('')}${combo}</ul>` : `<div class="muted jr-small">${esc(t('rq.sn.noAlts'))}</div>`;
      const state = sn.bot ? `<div class="muted jr-small">🤖 ${esc(t('rq.sn.botDone', { time: ctx.dateTime(sn.bot) }))}</div>`
        : sn.quiet ? `<div class="muted jr-small">${esc(t('rq.sn.quiet'))}</div>`
          : sn.told && sn.botCan ? `<div class="muted jr-small">${esc(t(sn.alts.length || combo ? 'rq.sn.botLater' : 'rq.sn.botLaterNone'))}</div>`
            : sn.told ? `<div class="muted jr-small">${esc(t('rq.sn.botNo'))}</div>` : '';
      const btn = sn.offer ? `<button type="button" class="btn btn--small btn--primary" data-rq-sn-offer="${r.id}">📨 ${esc(t('rq.sn.offer'))}</button>` : '';
      const same = sn.sameTrip ? `<div class="rq-sn__same">❗ ${esc(t('rq.sn.same'))}</div>` : '';
      return `<div class="rq-sn"><b>⛔ ${esc(t('rq.sn.title'))}</b><div>${esc(head)}</div>${same}${list}${state}${btn}</div>`;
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
      if (a.resolve) out.push(`<button type="button" class="btn btn--small btn--primary" data-rq-resolve="${r.id}">✅ ${esc(t(isB2b(r) ? 'rq.b2bDone' : 'rq.resolve'))}</button>`);
      if (a.lose && r.sender !== 'staff') out.push(`<button type="button" class="btn btn--small btn--danger-text" data-rq-lose="${r.id}">✖ ${esc(t('rq.lose'))}</button>`);
      // Кто пишет: «👷 Это сотрудник» / «🤝 Это агент» (номер запоминается) / «🏢 В B2B» (колонка) / «🙋 Это клиент» —
      // снять метку. Заявка из теста бота («🧪 Тест») — номер сотрудника не переводим в клиенты
      if (a.sender && !isTest(r)) {
        const sb = (kind, icon, key) => `<button type="button" class="btn btn--small" data-rq-sender="${kind}" data-id="${r.id}">${icon} ${esc(t(key))}</button>`;
        if (r.sender || r.stage === 'b2b') out.push(sb('client', '🙋', 'rq.isClient'));
        if (!r.sender && a.senderNumber) out.push(sb('staff', '👷', 'rq.isStaff'), sb('agent', '🤝', 'rq.isAgent'));
        if (r.sender !== 'b2b' && r.stage !== 'b2b' && r.sender !== 'staff' && ['new', 'work'].includes(r.stage) && a.move) {
          out.push(`<button type="button" class="btn btn--small" data-rq-b2b="${r.id}">🏢 ${esc(t('rq.toB2b'))}</button>`);
        }
      }
      if (a.reopen) out.push(`<button type="button" class="btn btn--small" data-rq-reopen="${r.id}">↩ ${esc(t('rq.reopen'))}</button>`);
      return out.length ? `<div class="req__actions rq-actions">${out.join('')}</div>` : '';
    }

    /** Заявка из теста бота: сотрудник писал боту как клиент (отметка «🧪 Тест · …») */
    const isTest = (r) => r.sender === 'staff' && String(r.senderNote || '').startsWith('🧪');

    /** Пишет агент: метка «🤝 Агент» или заявка из кабинета агента */
    const isAgent = (r) => r.sender === 'agent' || r.channel === 'agent';
    /** Предложение о сотрудничестве: метка «🏢 B2B» или колонка «🏢 B2B» */
    const isB2b = (r) => r.sender === 'b2b' || r.stage === 'b2b';

    /** Пишет сотрудник («👷», не клиент — в клиентские цифры не идёт), агент («🤝») или «🏢 B2B» */
    function senderLine(r) {
      if (isB2b(r)) return `<div class="rq-sender rq-sender--b2b">🏢 <b>${esc(t('rq.fromB2b'))}</b>${r.senderNote ? ` · ${esc(r.senderNote)}` : ''} <span class="muted">— ${esc(t('rq.fromB2bHint'))}</span></div>`;
      if (r.sender !== 'staff' && r.sender !== 'agent') return '';
      // Сотрудник проверял бота как клиент («тест»): только в портале, не в группе и не в цифрах
      if (isTest(r)) {
        const who = String(r.senderNote || '').replace(/^🧪[^·]*·?\s*/u, '');
        return `<div class="rq-sender rq-sender--test">🧪 <b>${esc(t('rq.fromTest'))}</b>${who ? ` · ${esc(who)}` : ''} <span class="muted">— ${esc(t('rq.fromTestHint'))}</span></div>`;
      }
      const note = r.senderNote ? ` · ${esc(r.senderNote)}` : '';
      return `<div class="rq-sender rq-sender--${r.sender}">${r.sender === 'staff' ? `👷 <b>${esc(t('rq.fromStaff'))}</b>${note} <span class="muted">— ${esc(t('rq.fromStaffHint'))}</span>` : `🤝 <b>${esc(t('rq.fromAgent'))}</b>${note}`}</div>`;
    }
    /** Метка на маленькой карточке (доска, телефон): «🤝 Агент» — оранжевая, «🏢 B2B» — серо-синяя */
    const senderTag = (r) => (isTest(r) ? `<span class="rq-stag rq-stag--test">🧪 ${esc(t('rq.testTag'))}</span>`
      : r.sender === 'staff' ? `<span class="rq-stag rq-stag--staff">👷 ${esc(t('rq.staffTag'))}</span>`
        : isB2b(r) ? `<span class="rq-stag rq-stag--b2b" title="${esc(t('rq.fromB2bHint'))}">🏢 ${esc(t('rq.b2bTag'))}</span>`
          : isAgent(r) ? `<span class="rq-stag rq-stag--agent" title="${esc(t('rq.agentHint'))}">🤝 ${esc(t('rq.agentTag'))}</span>` : '');

    /** Клиент уже пропадал после брони — «⚠ Только по предоплате» (клиенту причину не называем) */
    function poLine(r) {
      const p = r.prepayOnly;
      if (!p) return '';
      const last = p.last ? t('rq.po.last', { card: p.last.card || '', date: p.last.from ? `${p.last.from.slice(8, 10)}.${p.last.from.slice(5, 7)}` : '' }) : '';
      return `<div class="rq-sender rq-sender--po">⚠ <b>${esc(t('rq.po.only'))}</b>${p.times ? ` · ${esc(t('rq.po.gone', { n: p.times }))}` : ''}${last ? ` · ${esc(last)}` : ''}</div>`;
    }
    const poTag = (r) => (r.prepayOnly ? `<span class="rq-stag rq-stag--po" title="${esc(t('rq.po.only'))}">⚠ ${esc(t('rq.po.tag'))}</span>` : '');
    /** Все метки маленькой карточки после имени: предоплата, реклама, срочность */
    const marksTag = (r) => `${snTag(r)}${poTag(r)}${adTag(r)}${prioTag(r)}`;
    /** «⛔ Вариант заняли» — машину модели забронировали, ведущему предложить замену (детали — в карточке) */
    const snTag = (r) => (r.deal?.snatched ? `<span class="rq-stag rq-stag--sn" title="${esc(t('rq.sn.title'))}">⛔ ${esc(t('rq.sn.tag'))}</span>` : '');

    /** Срочность от бота: 🆘 действующая аренда, 🔥 готов к брони, 💸 торг, ❓ вопрос (только новые и в работе) */
    const PRIO_ICON = { urgent: '🆘', booking: '🔥', bargain: '💸', question: '❓' };
    function prioTag(r) {
      if (!PRIO_ICON[r.priority] || ['won', 'lost', 'done'].includes(r.stage) || r.archived) return '';
      // Агент или B2B: «❓ Вопрос» лишний — метка «🤝» / «🏢» уже говорит, кто и зачем
      if (r.priority === 'question' && (isAgent(r) || isB2b(r))) return '';
      return `<span class="rq-stag rq-stag--prio rq-stag--${r.priority}" title="${esc(t(`rq.prio.${r.priority}.hint`))}">${PRIO_ICON[r.priority]} ${esc(t(`rq.prio.${r.priority}`))}</span>`;
    }
    /** Клиент пришёл с рекламы «клик → WhatsApp» */
    const adText = (r) => [t('rq.ad'), r.ad?.title, r.ad?.app].filter(Boolean).join(' · ');
    const adTag = (r) => (r.ad ? `<span class="rq-stag rq-stag--ad" title="${esc(adText(r))}">📣 ${esc(t('rq.adTag'))}</span>` : '');
    const adLine = (r) => (r.ad ? `<div class="rq-sender rq-sender--ad">📣 ${esc(adText(r))}</div>` : '');
    const prioLine = (r) => (prioTag(r) ? `<div class="rq-sender rq-sender--prio">${PRIO_ICON[r.priority]} <b>${esc(t(`rq.prio.${r.priority}`))}</b> <span class="muted">— ${esc(t(`rq.prio.${r.priority}.hint`))}</span></div>` : '');

    /** Всё сделочное в карточку заявки (между данными заявки и «взять / комментарий») */
    const cardBlock = (r) => `${prioLine(r)}${senderLine(r)}${adLine(r)}${poLine(r)}${pipeline(r)}${dealBlock(r)}${buttons(r)}`;

    /* ---------------------------------------------------------- Доска */

    /** Адрес доставки, доставка или самовывоз и комментарий клиента — по одной строке (полностью — в заявке) */
    function extraLines(r, cls) {
      const how = r.handover === 'delivery' ? '🚚' : r.handover === 'pickup' ? '🏢' : '🕒';
      // Комбо: куски на 2–3 машинах («12.01–18.01 ADV 350 · 7801»)
      const dm = (iso) => `${String(iso).slice(8, 10)}.${String(iso).slice(5, 7)}`;
      return [
        r.combo ? [`🔀 ${t('rq.combo')}: ${r.combo.segments.map((x) => `${dm(x.from)}–${dm(x.to)} ${x.model} · ${x.plate}`).join(' → ')}`, ''] : null,
        r.stay ? [`📍 ${r.stay}`, ''] : null,
        r.handoverTime ? [`${how} ${r.handoverTime}`, ' muted'] : null,
        r.comment ? [`💬 ${String(r.comment).replace(/\s+/g, ' ')}`, ' muted'] : null
      ].filter(Boolean).map(([text, muted]) => `<div class="${cls}${muted} rq-line1" title="${esc(text)}">${esc(text)}</div>`).join('');
    }

    function card(r, canWork) {
      const what = whatOf(r);
      const waitMin = r.stage === 'new' ? Math.floor((Date.now() - Date.parse(r.createdAt)) / 60000) : null;
      const wait = waitMin === null ? '' : waitMin >= 60 ? t('rq.hours', { n: Math.floor(waitMin / 60) }) : t('rq.minutes', { n: waitMin });
      return `<article class="rqc rqc--${r.stage}${r.mine ? ' rqc--mine' : ''}${r.sender === 'staff' ? ' rqc--staff' : ''}" data-rq-card="${r.id}"${r.actions?.move ? ' draggable="true"' : ''} tabindex="0">
          <div class="rqc__top"><b>#${r.id}</b> ${CH[r.channel] || ''}${siteTag(r, true)}${r.direct ? ` <span title="${esc(t('req.directBadge', { name: r.direct.by || '' }))}">📱</span>` : ''}${quietIcon(r)}${r.deal?.unlinked || r.deal?.asks?.length || r.deal?.cancelAsk || r.deal?.staleAsk ? ` <span class="rq-flag" title="${esc(t(r.deal.unlinked ? 'rq.unlinked' : r.deal.cancelAsk ? 'rq.cancelAsk' : r.deal.staleAsk ? 'rq.staleAsk' : 'rq.askWhy', { stage: stageName(r.stage), date: dm(r.deal.staleAsk?.from || '') }))}">⚠</span>` : ''}${r.stage === 'new' ? ` <span class="rqc__wait">⏱ ${esc(wait)}</span>` : ''}</div>
          <div class="rqc__who">${esc(r.clientName || '—')}${r.clientUsername ? ` <span class="muted">@${esc(r.clientUsername)}</span>` : ''} ${senderTag(r)}${marksTag(r)}</div>
          ${what ? `<div class="rqc__what">${esc(what)}</div>` : ''}
          ${extraLines(r, 'rqc__by')}
          ${r.takenBy ? `<div class="rqc__by muted">👤 ${esc(r.takenBy)}</div>` : ''}
          ${r.deal?.lost ? `<div class="rqc__by muted">✖ ${esc(t(`rq.lost.${r.deal.lost.reason}`))}</div>` : ''}
          ${orderMark(r) ? `<div class="rqc__by">${orderMark(r)}</div>` : ''}
          ${cardFoot(r, canWork)}
        </article>`;
    }

    /** Низ карточки на доске: следующий шаг этапа + «Переписка» (клиент ждёт ответа — «Ответить» первой) */
    function cardFoot(r, canWork) {
      const wait = Boolean(r.waitingSince) && OPEN_STAGES.includes(r.stage);
      // Следующий шаг — вперёд по этапам; «Отказ» сюда не ставим (он в заявке)
      const next = stageActs(r, canWork, !wait).find((b) => !b.includes('data-rq-lose')) || '';
      const chat = chatButton(r, { cls: 'btn btn--small rqc__chat' });
      return `<div class="rqc__foot${next ? ' rqc__foot--two' : ''}">${wait ? chat + next : next + chat}</div>`;
    }

    function board(list, tasks = [], { canWork = false } = {}) {
      const old = (r) => ['done', 'lost'].includes(r.stage) && Date.now() - Date.parse(r.deal?.stageAt || r.createdAt) > OLD_MS;
      const oldTask = (x) => ['done', 'lost'].includes(x.stage) && Date.now() - Date.parse(x.stageAt || x.createdAt) > OLD_MS;
      let hidden = 0;
      const cols = STAGES.map((s) => {
        let items = list.filter((r) => r.stage === s);
        let own = tasks.filter((x) => x.stage === s);
        if (!st.showOld && !searching()) {
          const before = items.length + own.length;
          items = items.filter((r) => !old(r));
          own = own.filter((x) => !oldTask(x));
          hidden += before - items.length - own.length;
        }
        const html = [...own.map(taskMini), ...items.map((r) => card(r, canWork))].join('');
        return `<section class="rqb__col rqb__col--${s}" data-rq-col="${s}">
            <h3 class="rqb__head">${esc(stageName(s))} <span class="muted">${items.length + own.length}</span></h3>
            <div class="rqb__cards">${html || `<p class="muted rqb__empty">—</p>`}</div>
          </section>`;
      }).join('');
      return `<p class="muted rqb__hint">${esc(t('rq.boardHint'))}${hidden ? ` <button type="button" class="link" data-rq-old>${esc(t('rq.showOld', { n: hidden }))}</button>` : ''}</p>
        <div class="rqb" data-rq-board>${cols}</div>`;
    }

    /* ------------------------------- Телефон: мини-CRM как в «Игре» (экран уже 700 точек) */

    const DAY_MS = 86400000;
    const bkkDay = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
    const dayOf = (iso) => (!iso ? '' : String(iso).length <= 10 ? String(iso) : bkkDay(Date.parse(iso)));
    const ms = (iso) => Date.parse(iso) || 0;
    const agoText = (since) => {
      const min = Math.max(0, Math.floor((Date.now() - since) / 60000));
      return min >= 2 * 1440 ? t('rq.days', { n: Math.floor(min / 1440) }) : min >= 60 ? t('rq.hours', { n: Math.floor(min / 60) }) : t('rq.minutes', { n: min });
    };
    /** Последнее движение по заявке: этап, «взял», комментарий или действие */
    const lastMove = (r) => Math.max(ms(r.deal?.stageAt), ms(r.takenAt), ms(r.createdAt), ...(r.notes || []).map((n) => ms(n.at)));
    const issueFrom = (r) => r.deal?.booking?.from || r.dateFrom || '';
    const returnAt = (r) => r.deal?.issue?.to || r.deal?.booking?.to || r.dateTo || '';
    /** Возврат просрочен: время указано — через 30 минут после него; только день — со следующего дня */
    const returnLate = (r) => { const end = returnAt(r); return Boolean(end) && (String(end).length > 10 ? ms(end) + 30 * 60000 < Date.now() : end < bkkDay(Date.now())); };
    const OPEN_STAGES = ['new', 'work', 'b2b', 'booked', 'confirmed', 'rent'];
    const TILES = [...STAGES, 'all'];

    /** Горит / зависла / по плану — правила как в «Игре» */
    function heat(r) {
      if (!OPEN_STAGES.includes(r.stage)) return 'closed';
      if (r.stage === 'new' || r.waitingSince) return 'now';
      const today = bkkDay(Date.now());
      if (r.stage === 'work' && Date.now() - lastMove(r) > DAY_MS) return 'stuck';
      if (r.stage === 'b2b') return 'plan';
      if ((r.stage === 'booked' || r.stage === 'confirmed') && issueFrom(r) && dayOf(issueFrom(r)) < today) return 'stuck';
      if (r.stage === 'rent' && returnLate(r)) return 'stuck';
      return 'plan';
    }

    /** Метка справа: сколько ждёт, сколько без движения, когда выдача или возврат */
    function mark(r) {
      const tag = (cls, text) => `<span class="mcrm-m${cls ? ` mcrm-m--${cls}` : ''}">${esc(text)}</span>`;
      const today = bkkDay(Date.now());
      if (r.stage === 'new') return tag(Date.now() - ms(r.createdAt) >= 10 * 60000 ? 'bad' : '', t('rq.m.waits', { time: agoText(ms(r.createdAt)) }));
      if (r.waitingSince && OPEN_STAGES.includes(r.stage)) return tag('bad', t('rq.m.wrote', { time: agoText(ms(r.waitingSince)) }));
      if (r.stage === 'work') return tag(Date.now() - lastMove(r) > DAY_MS ? 'bad' : '', t('rq.m.idle', { time: agoText(lastMove(r)) }));
      if (r.stage === 'b2b') return tag('', t('rq.m.idle', { time: agoText(lastMove(r)) }));
      if (r.stage === 'booked' || r.stage === 'confirmed') {
        const d = dayOf(issueFrom(r));
        if (!d) return '';
        return d < today ? tag('bad', t('rq.m.issueWas', { day: dm(d) })) : d === today ? tag('warn', t('rq.m.issueToday')) : tag('', t('rq.m.issueOn', { day: dm(d) }));
      }
      if (r.stage === 'rent') {
        const d = dayOf(returnAt(r));
        if (!d) return '';
        return returnLate(r) ? tag('bad', t('rq.m.returnLate')) : d === today ? tag('warn', t('rq.m.returnToday')) : tag('', t('rq.m.until', { day: dm(d) }));
      }
      if (r.stage === 'lost' && r.deal?.lost) return tag('', `✖ ${t(`rq.lost.${r.deal.lost.reason}`)}`);
      if (r.stage === 'done') return tag('', dm(dayOf(r.deal?.stageAt)));
      return '';
    }

    /**
     * «Переписка» одним нажатием (телефон и доска) — всегда окно переписки в портале (ответ уходит
     * с номера компании), без перехода в WhatsApp или Telegram. Переписки нет (клиент не писал
     * на номер компании или боту) — то же окно с объяснением.
     */
    function chatButton(r, { cls = 'btn btn--small', primary = false } = {}) {
      const wait = Boolean(r.waitingSince) && OPEN_STAGES.includes(r.stage);
      return `<button type="button" class="${cls}${primary ? ' btn--primary' : ''}${wait ? ' is-wait' : ''}" data-req-chat="${r.id}" title="${esc(t('req.chat'))}">💬 ${esc(t(wait ? 'rq.m.answer' : 'req.chat'))}</button>`;
    }

    /** Действия этапа для быстрых кнопок — те же, что в заявке (с теми же подтверждениями); первым — следующий шаг */
    function stageActs(r, canWork, primary) {
      const a = r.actions || {};
      const acts = [];
      const btn = (attr, text, main = false) => `<button type="button" class="btn btn--small${main && primary ? ' btn--primary' : ''}" ${attr}>${esc(text)}</button>`;
      const model = String(r.model || '').replace(/\s*\(.*$/, '').trim();
      if (r.stage === 'new') {
        if (canWork && r.status === 'new') acts.push(btn(`data-req-take="${r.id}"`, `✋ ${t('rq.q.take')}`, true));
      } else if (r.stage === 'b2b') {
        // «🏢 B2B»: сотрудничество — «Завершена» без причины или «Отказ»; обратно — перетащить в «В работе»
        if (a.resolve) acts.push(btn(`data-rq-resolve="${r.id}"`, `✅ ${t('rq.b2bDone')}`, true));
        if (a.lose) acts.push(btn(`data-rq-lose="${r.id}"`, `✖ ${t('rq.lose')}`));
      } else if (r.stage === 'work' && a.resolve) {
        acts.push(btn(`data-rq-resolve="${r.id}"`, `✅ ${t('rq.resolve')}`, true));
      } else if (r.stage === 'work') {
        if (a.book) acts.push(btn(model && r.dateFrom ? `data-rq-book="${r.id}"` : `data-rq-book-other="${r.id}"`, `🚗 ${t('rq.q.book')}`, true));
        if (a.lose) acts.push(btn(`data-rq-lose="${r.id}"`, `✖ ${t('rq.lose')}`));
      } else if (r.stage === 'booked' || r.stage === 'confirmed') {
        if (a.issue) acts.push(btn(`data-rq-issue="${r.id}"`, `🔑 ${t('rq.q.issue')}`, true));
        if (a.confirm && !r.deal?.confirmed) acts.push(btn(`data-rq-confirm="${r.id}"`, `✅ ${t('rq.q.confirm')}`));
        if (a.lose) acts.push(btn(`data-rq-lose="${r.id}"`, `✖ ${t('rq.lose')}`));
      } else if (r.stage === 'lost' && a.reopen) {
        acts.push(btn(`data-rq-reopen="${r.id}"`, `↩ ${t('rq.reopen')}`));
      }
      return acts;
    }

    /** Кнопки на карточке (телефон): до двух действий этапа + «Переписка» всегда; клиент ждёт ответа — «Ответить» первой */
    function quick(r, canWork) {
      const wait = Boolean(r.waitingSince) && OPEN_STAGES.includes(r.stage);
      const two = stageActs(r, canWork, !wait).slice(0, 2);
      const chat = chatButton(r, { primary: wait || (!two.length && OPEN_STAGES.includes(r.stage)) });
      const list = wait ? [chat, ...two] : [...two, chat];
      return `<div class="mcrm-c__btns">${list.join('')}</div>`;
    }

    // Что и на какие даты: бронь из заявки, привязанная бронь или аренда — или то, что просил клиент
    function whatOf(r) {
      if (r.kind === 'question') return `💬 ${t('req.questionLine')}`;
      const b = r.deal?.booking?.state !== 'cancelled' ? r.deal?.booking : null;
      const x = b || r.deal?.linked || null;
      const from = x?.from || r.dateFrom;
      const to = x?.to || r.dateTo;
      return [x?.vehicle || String(r.model || '').replace(/\s*\(.*$/, ''), from ? `${dm(from)}–${dm(to)}` : ''].filter(Boolean).join(' · ');
    }
    const smallPill = (r) => `<span class="pill rq-pill rq-pill--${r.stage} mcrm-pill">${esc(stageName(r.stage))}</span>`;

    function phoneCard(r, canWork, withStage) {
      const h = heat(r);
      const what = whatOf(r);
      return `<article class="mcrm-c${h === 'now' ? ' mcrm-c--red' : h === 'stuck' ? ' mcrm-c--amber' : ''}${r.sender === 'staff' ? ' mcrm-c--staff' : ''}" data-rq-card="${r.id}" tabindex="0">
          <div class="mcrm-c__top"><b>#${r.id}</b> <span>${CH[r.channel] || ''}${siteTag(r, false)}${quietIcon(r)}</span><span class="mcrm-c__who">${esc(r.clientName || '—')}</span>${senderTag(r)}${marksTag(r)}${withStage ? smallPill(r) : ''}${mark(r)}</div>
          ${what ? `<div class="mcrm-c__what">${esc(what)}${r.deal?.booking?.prepaid ? ` · <span class="muted">${esc(t('rq.prepaid', { sum: ctx.money(r.deal.booking.prepaid) }))}</span>` : ''}</div>` : ''}
          ${extraLines(r, 'mcrm-c__by')}
          ${r.takenBy ? `<div class="mcrm-c__by muted">👤 ${esc(r.takenBy)}${r.direct ? ' · 📱' : ''}</div>` : ''}
          ${orderMark(r) ? `<div class="mcrm-c__by">${orderMark(r)}</div>` : ''}
          ${quick(r, canWork)}
        </article>`;
    }

    /**
     * Телефонный вид: плитки этапов, ниже «Важное» (все открытые заявки одним списком) или заявки одного этапа.
     * list — клиентские заявки без архива; tasks — внутренние; opts: { canWork, mine }
     */
    function phone(list, tasks, opts = {}) {
      const mine = Boolean(opts.mine);
      // Поиск — по всем заявкам (и старым закрытым); без поиска — открытые и закрытые за 2 недели
      const pool = arrange(list).filter((r) => (!mine || r.mine || r.stage === 'new') && (searching() || OPEN_STAGES.includes(r.stage) || Date.now() - ms(r.deal?.stageAt || r.createdAt) <= OLD_MS));
      const counts = { all: pool.length };
      pool.forEach((r) => { counts[r.stage] = (counts[r.stage] || 0) + 1; });
      const tile = TILES.includes(st.tile) ? st.tile : null;
      // Ищут без плитки — все найденные одним списком (в «Важном» закрытых не видно)
      const shownTile = tile || (searching() ? 'all' : null);
      const tiles = TILES.map((k) => {
        const n = counts[k] || 0;
        const cls = k === tile ? ' is-on' : k === 'new' && n ? ' is-hot' : !n ? ' is-zero' : '';
        return `<button type="button" class="mcrm-t${cls}" data-rq-tile="${k}" aria-pressed="${k === tile}"><b>${n}</b><small>${esc(t(`rq.tile.${k}`))}</small></button>`;
      }).join('');
      const canWork = Boolean(opts.canWork);
      let body;
      if (shownTile) {
        const items = pool.filter((r) => shownTile === 'all' || r.stage === shownTile);
        const own = searching() ? arrange((tasks || []).filter((x) => !mine || x.mine), { task: true }) : [];
        body = `<div class="mcrm-lh"><b>${esc(t(`rq.tile.${shownTile}`))} · ${items.length}</b><small>${esc(t(`rq.orderHint.${st.sort}`))}</small></div>
          ${own.length ? `<div class="mcrm-tasks">${own.map(taskMini).join('')}</div>` : ''}
          ${items.map((r) => phoneCard(r, canWork, shownTile === 'all')).join('') || `<p class="muted mcrm-empty">${esc(t(searching() ? 'rq.notFound' : 'rq.tileEmpty'))}</p>`}`;
      } else {
        // «Важное» — все открытые заявки одним списком в выбранном порядке (по умолчанию «Свежие»);
        // кто ждёт ответа — красная карточка, зависшая — жёлтая. Внутренние заявки — над списком
        const open = pool.filter((r) => OPEN_STAGES.includes(r.stage));
        const own = arrange((tasks || []).filter((x) => (x.stage === 'new' || x.stage === 'work') && (!mine || x.mine)), { task: true });
        body = `${own.length ? `<section class="mcrm-sec mcrm-sec--tasks"><h3 class="mcrm-sec__h"><span class="mcrm-dot"></span>${esc(t('rq.sec.tasks'))} · ${own.length}</h3><div class="mcrm-tasks">${own.map(taskMini).join('')}</div></section>` : ''}
          <div class="mcrm-lh"><b>${esc(t('rq.openList'))} · ${open.length}</b><small>${esc(t(`rq.orderHint.${st.sort}`))}</small></div>
          ${open.map((r) => phoneCard(r, canWork, true)).join('') || `<p class="mcrm-calm">✅ ${esc(t('rq.noOpen'))}</p>`}`;
      }
      return `<div class="mcrm">${tools(pool.length)}<div class="mcrm-tiles">${tiles}</div>${body}</div>`;
    }

    /* ------------------------------------ Поиск и порядок карточек (все виды) */

    /** Последняя активность: этап, «взял», комментарий, любое сообщение в переписке */
    const activity = (r) => Math.max(lastMove(r), ms(r.lastMsgAt), ms(r.waitingSince));
    const taskMove = (x) => Math.max(ms(x.stageAt), ms(x.createdAt), ...(x.notes || []).map((n) => ms(n.at)));

    /**
     * Порядок: «fresh» — где недавно что-то было, сверху (по умолчанию);
     * «num» — по порядку номеров: сверху последняя заявка, внизу №1
     */
    function order(task) {
      const act = task ? taskMove : activity;
      const by = st.sort === 'fresh' ? (a, b) => act(b) - act(a) || b.id - a.id : (a, b) => b.id - a.id;
      if (task) return by;
      // «Новые»: сначала срочные — 🆘 текущая аренда, 🤝 агент, 🔥 готов к брони, 💸 торг, ❓ вопрос, 🏢 B2B;
      // внутри одной срочности — выбранный порядок
      return (a, b) => (a.stage === 'new' && b.stage === 'new' ? prioRank(a) - prioRank(b) : 0) || by(a, b);
    }
    const PRIO_ORDER = ['urgent', 'booking', 'bargain', 'question'];
    // Агент просит бронь — сразу после «🆘 Срочно»; сотрудничество (B2B) — в конце
    const prioRank = (r) => {
      if (r.priority === 'urgent') return 0;
      if (isB2b(r)) return PRIO_ORDER.length + 2;
      if (isAgent(r)) return 0.5;
      const i = PRIO_ORDER.indexOf(r.priority);
      return i < 0 ? PRIO_ORDER.length : i;
    };

    const lower = (v) => String(v || '').toLocaleLowerCase();
    const words = () => lower(st.q).split(/\s+/).filter(Boolean);
    /** Каждое слово поиска есть в заявке: номер, имя, телефон, ник, модель, госномер, адрес, комментарий, кто ведёт, заметки */
    function matchReq(r, list) {
      const b = r.deal?.booking || {};
      const hay = lower([`#${r.id}`, r.clientName, r.clientUsername ? `@${r.clientUsername}` : '', r.clientPhone, r.model, b.vehicle, b.plate, r.stay, r.comment,
        r.takenBy, r.handoverTime, stageName(r.stage), r.deal?.contract?.number, ...(r.notes || []).map((n) => n.text),
        // Код брони с сайта: находится и «JM-SN27W», и «SN27W»
        ...(r.site || []).flatMap((x) => [x.code, String(x.code || '').replace(/^JM-/, '')])].join(' '));
      const digits = String(r.clientPhone || '').replace(/\D/g, '');
      return list.every((w) => {
        const num = w.replace(/^#/, '');
        if (/^\d+$/.test(num) && Number(num) === r.id) return true;
        if (w.startsWith('#')) return false;
        return hay.includes(w) || (/^\d{3,}$/.test(w) && digits.includes(w));
      });
    }
    function matchTask(x, list) {
      const hay = lower([taskNo(x), `#${x.id}`, x.title, x.details, x.from, x.to, ...(x.notes || []).map((n) => n.text)].join(' '));
      return list.every((w) => hay.includes(w) || Number(w.replace(/^[#вb]-?/i, '')) === x.id);
    }
    /** Отобрать по поиску и расставить по выбранному порядку */
    function arrange(list, { task = false } = {}) {
      const q = words();
      return (q.length ? list.filter((x) => (task ? matchTask(x, q) : matchReq(x, q))) : list.slice()).sort(order(task));
    }
    const searching = () => words().length > 0;

    /* ------------------------------------------- Код брони с сайта (JM-XXXXX) */

    // Код без похожих символов (siteDrafts.js): «JM-SN27W», «jm sn27w», «SN27W»
    const CODE_RE = /^(JM[\s-]*)?([23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5})$/i;
    function codeOfSearch() {
      const m = CODE_RE.exec(String(st.q || '').trim());
      return m ? { code: m[2].toUpperCase(), prefixed: Boolean(m[1]) } : null;
    }

    /** Что клиент выбрал на сайте: модель, даты, доставка, адрес, комментарий, когда отправил */
    function siteBody(x) {
      const dlv = (x.delivery || []).length === 2 ? t('site.dlv.both') : x.delivery?.[0] === 'to' ? t('site.dlv.to') : x.delivery?.[0] === 'back' ? t('site.dlv.back') : '';
      const via = x.channel === 'telegram' || (!x.channel && x.via === 'tg') ? 'Telegram' : 'WhatsApp';
      const lines = [
        x.kind === 'question' ? `💬 ${t('site.question')}` : [x.model, x.from ? `${dm(x.from)}–${dm(x.to)}` : ''].filter(Boolean).join(' · '),
        dlv ? `🚚 ${t('site.delivery')}: ${dlv}` : '',
        x.stay ? `📍 ${t('site.address')}: ${x.stay}` : '',
        x.handoverTime ? `🕑 ${t('site.time')}: ${x.handoverTime}` : '',
        x.message ? `💬 ${t('site.comment')}: ${x.message}` : '',
        x.combo ? `🔀 ${t('rq.combo')}: ${x.combo.segments.map((s) => `${dm(s.from)}–${dm(s.to)} ${s.model} · ${s.plate}`).join(' → ')}` : '',
        x.estimateThb ? `≈ ${ctx.money(x.estimateThb)}` : ''
      ].filter(Boolean);
      return `<div class="rq-site__body">${lines.map((l) => `<div>${esc(l)}</div>`).join('')}<div class="muted">${esc(t('site.sent', { time: ctx.dateTime(x.at), via }))}</div></div>`;
    }

    // Раскрытые «🌐 С сайта» — остаются раскрытыми, когда портал перерисовывает экран
    const siteOpen = new Set();
    document.addEventListener('toggle', (e) => {
      const d = e.target;
      if (!d?.matches?.('details.rq-site')) return;
      if (d.open) siteOpen.add(d.dataset.siteCode); else siteOpen.delete(d.dataset.siteCode);
    }, true);

    /** «🌐 С сайта · JM-XXXXX» в карточке заявки и шапке переписки; нажали — что клиент выбрал */
    function siteBlock(list) {
      if (!list?.length) return '';
      return list.map((x) => `<details class="rq-site" data-site-code="${esc(x.code)}"${siteOpen.has(x.code) ? ' open' : ''}><summary>🌐 ${esc(t('site.from'))} · <b>${esc(x.code)}</b></summary>${siteBody(x)}</details>`).join('');
    }
    const siteTag = (r, withCode) => (r.site?.length ? ` <span class="rq-sitetag" title="${esc(`${t('site.from')} · ${r.site[0].code}`)}">🌐${withCode ? ` ${esc(r.site[0].code)}` : ''}</span>` : '');

    /** Бот сам клиенту не пишет: 🚫 не доходит, 🔕 просил не писать, 💤 молчит больше 3 дней (пока заявка открыта) */
    function quietIcon(r) {
      const x = r.botQuiet;
      if (!x || (x.why === 'stale' && !['new', 'work'].includes(r.stage))) return '';
      return ` <span title="${esc(t(`bt.quiet.${x.why}`, { date: ctx.dateTime(x.at) }))}">${{ stop: '🔕', stale: '💤' }[x.why] || '🚫'}</span>`;
    }

    /** Ищут по коду, а заявки с ним в списке нет: черновик с сайта, заявка по коду или «Создать заявку» */
    function siteBox() {
      const c = codeOfSearch();
      if (!c) return '';
      const s = st.site;
      if (!s || s.code !== c.code) { loadSite(c.code); return `<p class="muted rq-sitebox__note">${esc(t('site.loading'))}</p>`; }
      if (s.loading) return `<p class="muted rq-sitebox__note">${esc(t('site.loading'))}</p>`;
      if (s.err) return c.prefixed ? `<p class="md-status is-error rq-sitebox__note">${esc(t('site.loadErr'))}</p>` : '';
      const d = s.data;
      // Без «JM-» пять букв могут быть и словом — молчим, если такого кода нет
      if (!d?.found) return c.prefixed ? `<p class="muted rq-sitebox__note">🔎 ${esc(t('site.notFound', { code: `JM-${c.code}` }))}</p>` : '';
      const r = d.request;
      let tail;
      if (r) {
        const where = r.archived ? t('site.reqArchived') : r.takenBy ? t('req.takenBy', { name: r.takenBy }) : t('req.newPill');
        tail = `<p class="rq-sitebox__req">📋 ${esc(t('site.hasRequest', { id: r.id }))} · <span class="muted">${esc(where)}</span></p>
          <button type="button" class="btn btn--small btn--primary" data-rq-site-open="${r.id}">${esc(t('site.open', { id: r.id }))}</button>`;
      } else if (d.claimedAt) {
        tail = `<p class="muted">${esc(t('site.claimedNoReq'))}</p>`;
      } else {
        const form = ctx.canWork() ? `
          <form class="rq-siteform" data-rq-site-form="${esc(c.code)}">
            <p class="muted">${esc(t('site.createHint'))}</p>
            <div class="rq-siteform__row">
              <input class="search" name="name" maxlength="80" required autocomplete="off" placeholder="${esc(t('site.name'))}" aria-label="${esc(t('site.name'))}">
              <input class="search" name="phone" maxlength="64" required autocomplete="off" placeholder="${esc(t('site.phone'))}" aria-label="${esc(t('site.phone'))}">
            </div>
            ${s.msg ? `<p class="md-status is-error" role="status">${esc(s.msg)}</p>` : ''}
            <button type="submit" class="btn btn--small btn--primary"${st.busy ? ' disabled' : ''}>＋ ${esc(t('site.create'))}</button>
          </form>` : '';
        tail = `<p class="muted">${esc(t('site.unsent'))}${d.fresh ? '' : ` ${esc(t('site.old'))}`}</p>${form}`;
      }
      return `<div class="card rq-sitebox">
          <div class="rq-sitebox__h">🌐 <b>${esc(d.code)}</b> · ${esc(t('site.from'))}</div>
          ${siteBody(d)}
          ${tail}
        </div>`;
    }

    async function loadSite(code) {
      st.site = { code, loading: true };
      try {
        const data = await api(`/requests/site-code?code=${encodeURIComponent(code)}`);
        if (st.site?.code === code) st.site = { code, data };
      } catch (err) {
        if (st.site?.code === code) st.site = { code, err: err.code || err.message };
      }
      ctx.rerender();
    }

    /** «Создать заявку» из черновика: имя и телефон (или @ник) со слов клиента; заявка — на того, кто создал */
    async function createFromCode(form) {
      if (st.busy) return;
      st.busy = true;
      const code = form.dataset.rqSiteForm;
      try {
        const res = await api('/requests/from-code', { body: { code, name: form.elements.name.value, phone: form.elements.phone.value } });
        st.site = null;
        st.q = `#${res.id}`;
        await ctx.reload();
        ctx.flash(t('site.created', { id: res.id }));
      } catch (err) {
        const known = ['contact_required', 'already_used', 'not_found', 'bad_code'].includes(err.code);
        st.site = { ...st.site, msg: known ? t(`site.err.${err.code}`, { id: err.data?.requestId || '—' }) : err.message };
        ctx.rerender();
      } finally {
        st.busy = false;
      }
    }

    /** Метка под порядок «Свежие»: «активность 2 ч назад» */
    function orderMark(r) {
      if (st.sort === 'fresh') return `<span class="rq-om">🕑 ${esc(t('rq.freshAgo', { time: agoText(activity(r)) }))}</span>`;
      return '';
    }

    /** Поиск и порядок — над списком, доской и телефонным видом */
    function tools(found) {
      const chips = ['fresh', 'num'].map((k) => `<button type="button" class="chip" data-rq-sort="${k}" aria-pressed="${st.sort === k}" title="${esc(t(`rq.orderHint.${k}`))}">${esc(t(`rq.order.${k}`))}</button>`).join('');
      return `<div class="rq-tools">
          <input class="search rq-tools__q" type="search" data-rq-search value="${esc(st.q)}" placeholder="${esc(t('rq.searchPh'))}" aria-label="${esc(t('rq.searchPh'))}" autocomplete="off">
          <div class="chips rq-tools__sort" role="group" aria-label="${esc(t('rq.orderBy'))}"><span class="muted rq-tools__lbl">${esc(t('rq.orderBy'))}</span>${chips}</div>
        </div>${searching() ? `<p class="muted rq-tools__found">${esc(t('rq.found', { n: found }))} · <button type="button" class="link" data-rq-search-clear>${esc(t('rq.searchClear'))}</button></p>` : ''}${searching() && !found ? siteBox() : ''}`;
    }

    /** Ввод в поиске: перерисовать и вернуть курсор на место */
    function onInput(event) {
      if (!event.target.matches?.('[data-rq-search]')) return false;
      // Начали искать — по всем этапам (плиткой потом можно сузить)
      if (!st.q.trim() && event.target.value.trim()) st.tile = null;
      st.q = event.target.value;
      const caret = event.target.selectionStart;
      ctx.rerender();
      const input = document.querySelector('[data-rq-search]');
      if (input) { input.focus(); try { input.setSelectionRange(caret, caret); } catch { /* type=search */ } }
      return true;
    }

    /* ------------------------------------------------------- Окна */

    function dialogEl() {
      let dlg = document.getElementById('rq-dialog');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'rq-dialog';
        dlg.className = 'sheet rq-sheet';
        document.body.append(dlg);
        dlg.addEventListener('close', () => { st.mode = null; st.id = null; st.msg = null; st.prefill = null; });
      }
      return dlg;
    }

    function paint() {
      const dlg = dialogEl();
      if (String(st.mode || '').startsWith('task')) return paintTask(dlg);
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
            ${LOST.map((k, i) => `<label class="check"><input type="radio" name="reason" value="${k}"${(st.reason ? k === st.reason : i === 0) ? ' checked' : ''}> ${esc(t(`rq.lost.${k}`))}</label>`).join('')}
            <textarea class="search" name="note" rows="2" maxlength="300" placeholder="${esc(t('rq.loseNote'))}"></textarea>
            <p class="muted">${esc(t('rq.noClientMsg'))}</p>
            <div class="md-buttons"><button type="button" class="btn" data-rq-close>${esc(t('rq.cancel'))}</button>
              <button type="submit" class="btn btn--danger"${st.busy ? ' disabled' : ''}>${esc(t('rq.loseDo'))}</button></div>${msg}
          </form>`;
      } else if (st.mode === 'move' && needVehicle(r, st.stage)) {
        // На «Бронь» / «Аренда» без техники: оформить сейчас, выбрать уже оформленную или оформят позже
        const a = r.actions || {};
        const now = st.stage === 'rent' ? a.issue : a.book;
        const opt = (attr, icon, title, hint, primary) => `<button type="button" class="btn rq-movehow__b${primary ? ' btn--primary' : ''}" ${attr}${st.busy ? ' disabled' : ''}><b>${icon} ${esc(title)}</b><span>${esc(hint)}</span></button>`;
        body = `${head(t('rq.moveTitle'))}
          <p>${esc(t('rq.moveAsk', { id: r.id, from: stageName(r.stage), to: stageName(st.stage) }))}</p>
          <p class="muted">${esc(t('rq.moveHow'))}</p>
          <div class="rq-movehow">
            ${now ? opt('data-rq-move-now', '🚗', t('rq.moveNow'), t(st.stage === 'rent' ? 'rq.moveNowHint.rent' : 'rq.moveNowHint.booked'), true) : ''}
            ${opt('data-rq-move-link', '🔗', t('rq.moveDone'), t('rq.moveDoneHint'), !now)}
            ${opt('data-rq-move-do', '⏳', t('rq.moveLater'), t('rq.moveLaterHint'), false)}
          </div>
          <div class="md-buttons"><button type="button" class="btn" data-rq-close>${esc(t('rq.cancel'))}</button></div>${msg}`;
      } else if (st.mode === 'link') {
        const o = st.links;
        const row = (c) => `<div class="rq-link${c.match ? ' is-match' : ''}">
            <div class="rq-link__what"><b>${esc(t(`rq.kind.${c.kind}`))}</b> · <b>${esc(c.vehicle || '—')}</b>${c.plate ? ` (${esc(c.plate)})` : ''} · ${esc(dm(c.from))}–${esc(dm(c.to))}
              <div class="muted jr-small">${esc([c.client, t(`rq.src.${c.src}`), c.by ? t('rq.linkBy', { by: c.by }) : '', ctx.dateTime(c.at)].filter(Boolean).join(' · '))}${c.match ? ` · <span class="rq-link__m">✓ ${esc(t(`rq.linkMatch.${c.match}`))}</span>` : ''}</div></div>
            ${c.linked ? `<span class="muted jr-small">✓ ${esc(t('rq.linkedOk'))}</span>` : `<button type="button" class="btn btn--small${c.match ? ' btn--primary' : ''}" data-rq-link-pick="${esc(c.ref)}"${st.busy ? ' disabled' : ''}>${esc(t('rq.linkPick'))}</button>`}
          </div>`;
        body = `${head(t('rq.linkTitle'))}
          <p class="muted">${esc(t('rq.linkHint'))}</p>
          ${!o ? `<p class="muted">${esc(t('app.loading'))}</p>` : o.list.length ? `<div class="rq-links">${o.list.map(row).join('')}</div>` : `<p class="muted">${esc(t('rq.linkEmpty'))}</p>`}
          <div class="md-buttons"><button type="button" class="btn" data-rq-close>${esc(t('rq.cancel'))}</button></div>${msg}`;
      } else if (st.mode === 'move') {
        body = `${head(t('rq.moveTitle'))}
          <p>${esc(t('rq.moveAsk', { id: r.id, from: stageName(r.stage), to: stageName(st.stage) }))}</p>
          ${st.stage === 'b2b' ? `<p class="muted">${esc(t('rq.moveB2b'))}</p>` : ''}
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
      Object.assign(st, { mode, id: Number(id), msg: null, busy: false, preview: null, options: null, stage: null, links: null, reason: null }, extra);
      paint();
    }

    /** После обновления списка — открытое окно с карточкой тоже обновить */
    function afterRender() {
      const dlg = document.getElementById('rq-dialog');
      if (dlg?.open && (st.mode === 'card' || st.mode === 'task') && !dlg.querySelector('form [name]:focus, textarea:focus, input:focus')) paint();
    }

    /* --------------------------------------- Внутренние заявки (от коллег) */

    const TASK_COLS = ['new', 'work', 'done', 'lost'];
    const taskById = (id) => ctx.tasks().find((x) => x.id === Number(id)) || null;
    const taskNo = (x) => t('rt.no', { id: x.id });
    /** Срок: до конца дня (или до указанного времени) по Пхукету */
    const dueMs = (due) => (due ? Date.parse(due.length > 10 ? `${due}:00+07:00` : `${due}T23:59:59+07:00`) : null);
    const overdue = (x) => ['new', 'work'].includes(x.stage) && x.due && dueMs(x.due) < Date.now();
    const dueText = (due) => (due ? `${ctx.shortDate(due.slice(0, 10))}${due.length > 10 ? ` ${due.slice(11, 16)}` : ''}` : '');
    const prioPill = (x) => (x.priority === 'urgent' ? `<span class="pill rq-pill--lost">🔥 ${esc(t('rt.p.urgent'))}</span>` : x.priority === 'high' ? `<span class="pill rq-pill--booked">❗ ${esc(t('rt.p.high'))}</span>` : '');
    const taskStageName = (s) => t(`rt.stage.${s}`);

    function taskNotes(x) {
      const list = (x.notes || []).filter((n) => n.kind !== 'create');
      if (!list.length) return '';
      const what = (n) => (n.kind === 'comment' ? `💬 ${esc(n.text)}` : `${esc(t(`rt.note.${n.kind}`))}${n.text ? ` (${esc(n.text)})` : ''}`);
      return `<ul class="req-notes">${list.map((n) => `<li><span class="muted">${esc(ctx.dateTime(n.at))} · ${esc(n.by || '—')}:</span> ${what(n)}</li>`).join('')}</ul>`;
    }

    function taskButtons(x) {
      const a = x.actions || {};
      const b = [];
      if (a.start) b.push(`<button type="button" class="btn btn--small btn--primary" data-rt-stage="work" data-rt-id="${x.id}">▶ ${esc(t('rt.start'))}</button>`);
      if (a.done) b.push(`<button type="button" class="btn btn--small${a.start ? '' : ' btn--primary'}" data-rt-done="${x.id}">✔ ${esc(t('rt.done'))}</button>`);
      if (a.edit) b.push(`<button type="button" class="btn btn--small" data-rt-edit="${x.id}">✏ ${esc(t('rt.edit'))}</button>`);
      if (a.reopen) b.push(`<button type="button" class="btn btn--small" data-rt-stage="work" data-rt-id="${x.id}">↩ ${esc(t('rt.reopen'))}</button>`);
      if (st.taskComment !== x.id) b.push(`<button type="button" class="btn btn--small" data-rt-comment="${x.id}">💬 ${esc(t('req.comment'))}</button>`);
      if (a.cancel) b.push(`<button type="button" class="btn btn--small btn--danger-text" data-rt-cancel="${x.id}">✖ ${esc(t('rt.cancel'))}</button>`);
      // Владелец и админ: в архив / из архива, удалить совсем
      if (a.archive) b.push(`<button type="button" class="btn btn--small" data-rt-archive="${x.id}" data-on="1">${esc(t('req.toArchive'))}</button>`);
      if (a.restore) b.push(`<button type="button" class="btn btn--small" data-rt-archive="${x.id}" data-on="0">${esc(t('req.restore'))}</button>`);
      if (a.remove) b.push(`<button type="button" class="btn btn--small btn--danger-text" data-rt-delete="${x.id}">${esc(t('req.delete'))}</button>`);
      const form = st.taskComment === x.id ? `<form class="req-note-form" data-rt-comment-form="${x.id}">
          <textarea class="search" name="text" rows="2" maxlength="2000" required placeholder="${esc(t('rt.commentPh'))}"></textarea>
          <div class="req__actions"><button type="submit" class="btn btn--small btn--primary">${esc(t('req.commentSave'))}</button>
          <button type="button" class="btn btn--small" data-rt-comment-cancel>${esc(t('req.cancel'))}</button></div></form>` : '';
      return `<div class="req__actions rq-actions">${b.join('')}</div>${form}`;
    }

    /** Карточка внутренней заявки (список и окно) */
    function taskCard(x) {
      const late = overdue(x);
      return `<article class="card req req--task${late ? ' req--late' : ''}" data-rt-card="${x.id}">
          <div class="req__head">
            <span class="req__id">${esc(taskNo(x))}</span>
            <span class="pill rq-pill rq-pill--${x.stage === 'lost' ? 'lost' : x.stage}">${esc(taskStageName(x.stage))}</span>
            <span class="pill rq-pill--internal">🗂 ${esc(t('rt.internal'))}</span>
            ${x.archived ? `<span class="pill">${esc(t('req.archivedPill'))}</span>` : ''}
            ${prioPill(x)}
            <span class="req__time">${esc(ctx.dateTime(x.createdAt))}</span>
          </div>
          <div class="req__line"><b>${esc(x.title)}</b></div>
          ${x.details ? `<div class="req__line">${esc(x.details).replace(/\n/g, '<br>')}</div>` : ''}
          <div class="req__line">👤 ${esc(x.from)} → <b>${esc(x.to || t('rt.nobody'))}</b></div>
          ${x.due ? `<div class="req__line${late ? ' rt-late' : ''}">⏰ ${esc(t(late ? 'rt.overdue' : 'rt.dueLine', { due: dueText(x.due) }))}</div>` : ''}
          ${taskNotes(x)}
          ${taskButtons(x)}
        </article>`;
    }

    function taskMini(x) {
      const late = overdue(x);
      return `<article class="rqc rqc--task rqc--${x.stage} rqc--prio-${x.priority}" data-rq-task="${x.id}"${x.actions?.move ? ' draggable="true"' : ''} tabindex="0">
          <div class="rqc__top"><b>🗂 ${esc(taskNo(x))}</b>${x.priority === 'urgent' ? ' 🔥' : x.priority === 'high' ? ' ❗' : ''}${x.due ? ` <span class="rqc__due${late ? ' is-late' : ''}">⏰ ${esc(dueText(x.due))}</span>` : ''}</div>
          <div class="rqc__who">${esc(x.title)}</div>
          <div class="rqc__by muted">→ ${esc(x.to || t('rt.nobody'))}</div>
        </article>`;
    }

    function taskForm(x) {
      const list = ctx.assignees();
      const me = ctx.me();
      const due = x?.due || '';
      const opts = [`<option value="">${esc(t('rt.nobody'))}</option>`, ...list.map((a) => `<option value="${esc(a.email)}"${(x ? x.toEmail === a.email : st.prefill?.assigneeEmail === a.email) ? ' selected' : ''}>${esc(a.name)}${a.email === me ? ` (${esc(t('rt.me'))})` : ''}</option>`)].join('');
      return `<form class="rt-form" data-rt-form="${x?.id || ''}">
          <label class="field">${esc(t('rt.title'))}<input class="search" name="title" maxlength="200" required value="${esc(x?.title || '')}" placeholder="${esc(t('rt.titlePh'))}"></label>
          <label class="field">${esc(t('rt.details'))}<textarea class="search" name="details" rows="4" maxlength="3000" placeholder="${esc(t('rt.detailsPh'))}">${esc(x?.details || '')}</textarea></label>
          <label class="field">${esc(t('rt.to'))}<select name="assignee">${opts}</select></label>
          <div class="rt-form__row">
            <label class="field">${esc(t('rt.due'))}<input class="search" type="date" name="dueDate" value="${esc(due.slice(0, 10))}"></label>
            <label class="field">${esc(t('rt.dueTime'))}<input class="search" type="time" name="dueTime" value="${esc(due.slice(11, 16))}"></label>
            <label class="field">${esc(t('rt.priority'))}<select name="priority">${['normal', 'high', 'urgent'].map((p) => `<option value="${p}"${(x?.priority || 'normal') === p ? ' selected' : ''}>${esc(t(`rt.p.${p}`))}</option>`).join('')}</select></label>
          </div>
          <p class="muted">${esc(t('rt.notifyNote'))}</p>
          <div class="md-buttons"><button type="button" class="btn" data-rq-close>${esc(t('rq.cancel'))}</button>
            <button type="submit" class="btn btn--primary"${st.busy ? ' disabled' : ''}>${esc(t(x ? 'rt.save' : 'rt.create'))}</button></div>
        </form>`;
    }

    function paintTask(dlg) {
      const x = st.mode === 'taskNew' ? null : taskById(st.id);
      if (st.mode !== 'taskNew' && !x) { if (dlg.open) dlg.close(); return; }
      const head = (title, sub) => `<div class="sheet__head"><div><div class="muted">${esc(sub || '')}</div><h2>${esc(title)}</h2></div>
        <button type="button" class="icon-btn icon-btn--plain" data-rq-close aria-label="${esc(t('rq.close'))}">×</button></div>`;
      const msg = st.msg ? `<p class="md-status is-${st.msg.kind}" role="status">${esc(st.msg.text)}</p>` : '';
      let body = '';
      if (st.mode === 'task') body = `${head(t('rt.cardTitle'), taskNo(x))}${taskCard(x)}${msg}`;
      else if (st.mode === 'taskNew' || st.mode === 'taskEdit') body = `${head(t(x ? 'rt.editTitle' : 'rt.newTitle'), x ? taskNo(x) : '')}${taskForm(x)}${msg}`;
      else if (st.mode === 'taskDone' || st.mode === 'taskCancel') {
        const done = st.mode === 'taskDone';
        body = `${head(t(done ? 'rt.doneTitle' : 'rt.cancelTitle'), taskNo(x))}
          <p><b>${esc(x.title)}</b></p>
          <form class="rq-lost" data-rt-close-form="${done ? 'done' : 'lost'}">
            <textarea class="search" name="note" rows="3" maxlength="500" placeholder="${esc(t(done ? 'rt.doneNote' : 'rt.cancelNote'))}"></textarea>
            <p class="muted">${esc(t(x.own ? 'rt.closeNoteSelf' : 'rt.closeNoteOther', { name: x.from }))}</p>
            <div class="md-buttons"><button type="button" class="btn" data-rq-close>${esc(t('rq.cancel'))}</button>
              <button type="submit" class="btn ${done ? 'btn--primary' : 'btn--danger'}"${st.busy ? ' disabled' : ''}>${esc(t(done ? 'rt.doneDo' : 'rt.cancelDo'))}</button></div>${msg}
          </form>`;
      } else if (st.mode === 'taskMove') {
        body = `${head(t('rq.moveTitle'), taskNo(x))}
          <p>${esc(t('rt.moveAsk', { no: taskNo(x), from: taskStageName(x.stage), to: taskStageName(st.stage) }))}</p>
          <div class="md-buttons"><button type="button" class="btn" data-rq-close>${esc(t('rq.cancel'))}</button>
            <button type="button" class="btn btn--primary" data-rt-move-do${st.busy ? ' disabled' : ''}>${esc(t('rq.moveDo'))}</button></div>${msg}`;
      }
      dlg.innerHTML = `<div class="sheet__body">${body}</div>`;
      if (!dlg.open) dlg.showModal();
    }

    async function taskCall(path, body, okText) {
      st.busy = true;
      if (dialogEl().open) paint();
      try {
        const r = await api(path, { body });
        // Поставили из «Игры» — игре сказать, кому (персонаж покажет «новая задача»)
        const after = path === '/tasks/save' && !body.id ? st.prefill?.onSaved : null;
        st.busy = false;
        st.taskComment = null;
        if (after) after({ id: r.id, assigneeEmail: body.assigneeEmail || '' });
        if (dialogEl().open && st.mode !== 'task') dialogEl().close();
        if (okText) ctx.flash(okText);
        await ctx.reload();
        return true;
      } catch (err) {
        st.busy = false;
        const text = t(err.code === 'title_required' ? 'rt.titleRequired' : err.code === 'not_yours' || err.code === 'read_only' ? 'req.notYours' : 'rq.failed');
        if (dialogEl().open) { st.msg = { kind: 'error', text }; paint(); } else ctx.flash(text);
        return false;
      }
    }

    function readTaskForm(form) {
      const e = form.elements;
      const date = e.dueDate.value;
      return {
        id: Number(form.dataset.rtForm) || undefined, title: e.title.value, details: e.details.value, assigneeEmail: e.assignee.value,
        due: date ? (e.dueTime.value ? `${date}T${e.dueTime.value}` : date) : '', priority: e.priority.value
      };
    }

    function taskClick(el) {
      let b;
      if (el.closest('[data-rt-new]')) { Object.assign(st, { mode: 'taskNew', id: null, msg: null, busy: false }); paint(); return true; }
      if ((b = el.closest('[data-rq-task]')) && !el.closest('button, a')) { Object.assign(st, { mode: 'task', id: Number(b.dataset.rqTask), msg: null }); paint(); return true; }
      if ((b = el.closest('[data-rt-edit]'))) { Object.assign(st, { mode: 'taskEdit', id: Number(b.dataset.rtEdit), msg: null, busy: false }); paint(); return true; }
      if ((b = el.closest('[data-rt-done]'))) { Object.assign(st, { mode: 'taskDone', id: Number(b.dataset.rtDone), msg: null, busy: false }); paint(); return true; }
      if ((b = el.closest('[data-rt-cancel]'))) { Object.assign(st, { mode: 'taskCancel', id: Number(b.dataset.rtCancel), msg: null, busy: false }); paint(); return true; }
      if ((b = el.closest('[data-rt-archive]'))) {
        const on = b.dataset.on === '1';
        b.disabled = true;
        taskCall('/tasks/archive', { id: Number(b.dataset.rtArchive), archived: on }, t(on ? 'rt.archivedOk' : 'rt.restoredOk')).then((ok) => { if (ok && dialogEl().open && st.mode === 'task') dialogEl().close(); });
        return true;
      }
      if ((b = el.closest('[data-rt-delete]'))) {
        const x = taskById(Number(b.dataset.rtDelete));
        if (!window.confirm(t('rt.deleteConfirm', { no: x ? taskNo(x) : b.dataset.rtDelete }))) return true;
        b.disabled = true;
        taskCall('/tasks/delete', { id: Number(b.dataset.rtDelete) }, t('rt.deletedOk')).then((ok) => { if (ok && dialogEl().open) dialogEl().close(); });
        return true;
      }
      if ((b = el.closest('[data-rt-stage]'))) { b.disabled = true; taskCall('/tasks/stage', { id: Number(b.dataset.rtId), stage: b.dataset.rtStage }); return true; }
      if ((b = el.closest('[data-rt-comment]'))) { st.taskComment = Number(b.dataset.rtComment); if (dialogEl().open && st.mode === 'task') paint(); else ctx.rerender(); return true; }
      if (el.closest('[data-rt-comment-cancel]')) { st.taskComment = null; if (dialogEl().open && st.mode === 'task') paint(); else ctx.rerender(); return true; }
      if (el.closest('[data-rt-move-do]')) { taskCall('/tasks/stage', { id: st.id, stage: st.stage }); return true; }
      return false;
    }

    function taskSubmit(event) {
      const form = event.target.closest?.('[data-rt-form], [data-rt-close-form], [data-rt-comment-form]');
      if (!form) return false;
      event.preventDefault();
      if (form.matches('[data-rt-form]')) {
        const body = readTaskForm(form);
        taskCall('/tasks/save', body, t(body.id ? 'rt.saved' : 'rt.created'));
      } else if (form.matches('[data-rt-close-form]')) {
        const stage = form.dataset.rtCloseForm;
        taskCall('/tasks/stage', { id: st.id, stage, note: form.elements.note.value }, t(stage === 'done' ? 'rt.doneOk' : 'rt.cancelOk'));
      } else {
        const text = form.elements.text.value.trim();
        if (text) taskCall('/tasks/comment', { id: Number(form.dataset.rtCommentForm), text });
      }
      return true;
    }

    /* ------------------------------------------------------ Действия */

    const bookingPrefill = (r, vehicleId, client) => ({
      vehicleId: vehicleId || undefined, bookFrom: r.dateFrom || undefined, bookTo: r.dateTo || undefined,
      clientName: client?.name || r.clientName || undefined, clientPhone: client?.phone || r.clientPhone || undefined, requestId: r.id,
      // Как клиент получит технику (доставка или в офисе) — со слов клиента; есть адрес, а ответа нет — доставка.
      // Адрес — только для доставки; время — «ЧЧ:ММ» из ответа клиента («около 14:30» → 14:30)
      handover: ['delivery', 'pickup'].includes(r.handover) ? r.handover : r.stay ? 'delivery' : undefined,
      deliveryAddress: r.handover !== 'pickup' && r.stay ? r.stay : undefined,
      deliveryTime: timeOf(r.handoverTime),
      // Комбо: машина брони — первый кусок, остальные куски — в форме брони
      ...(r.combo && (!vehicleId || Number(vehicleId) === Number(r.combo.segments[0].vehicleId)) ? { combo: r.combo.segments } : {})
    });
    function timeOf(text) {
      const m = /(?:^|\D)(\d{1,2}):(\d{2})(?!\d)/.exec(String(text || ''));
      return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? `${m[1].padStart(2, '0')}:${m[2]}` : undefined;
    }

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
      // Комбо — сразу форма брони с кусками (машины уже выбраны: нужная модель и замена)
      if (r.combo && r.combo.segments.every((x) => x.vehicleId)) {
        let client = null;
        try { client = (await api(`/requests/deal?id=${r.id}`)).client; } catch { /* без телефона */ }
        if (dialogEl().open) dialogEl().close();
        ctx.openBooking(bookingPrefill(r, r.combo.segments[0].vehicleId, client));
        return;
      }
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
        st.msg = { kind: 'error', text: t(err.code === 'send_failed' ? 'rq.sendFailed' : err.code === 'client_blocked' ? 'bt.quiet.blocked' : err.code === 'no_channel' ? 'rq.cantSend' : 'rq.failed') };
        if (st.preview) st.preview.text = text;
        paint();
      }
    }

    /** На «Бронь» / «Аренда» без техники — спросить, какая техника (а не просто перенести) */
    function needVehicle(r, stage) {
      if (!['booked', 'confirmed', 'rent'].includes(stage)) return false;
      const d = r.deal || {};
      return !((d.booking && d.booking.state !== 'cancelled') || d.contract || d.issue || d.linked);
    }

    /** «Уже оформлено» / «🔗 Привязать»: свежие брони и аренды портала и отчётов группы */
    async function openLinks(id) {
      openMode('link', id);
      try { st.links = await api(`/requests/links?id=${Number(id)}`); } catch { st.links = { list: [] }; st.msg = { kind: 'error', text: t('rq.failed') }; }
      paint();
    }

    /** Привязать, ответить «Да / Нет» на вопрос, отвязать */
    async function linkCall(body) {
      const inDialog = dialogEl().open && st.mode === 'link';
      if (inDialog) { st.busy = true; paint(); }
      try {
        await api('/requests/link', { body });
        if (inDialog) dialogEl().close();
        if (!body.off && body.answer !== 'no') ctx.flash(t('rq.linkedOk'));
        await ctx.reload();
      } catch (err) {
        const text = t(err.code === 'linked_elsewhere' ? 'rq.linkElsewhere' : err.code === 'already_taken' ? 'rq.alreadyTaken' : err.code === 'not_yours' ? 'req.notYours' : 'rq.failed');
        if (inDialog) { st.busy = false; st.msg = { kind: 'error', text }; paint(); } else { ctx.flash(text); ctx.reload(); }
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

    /** «👷 Это сотрудник» / «🤝 Это агент» / «🙋 Это клиент»: номер запоминается, бот дальше отвечает ему так же */
    async function markSender(b, id, kind) {
      if (!window.confirm(t({ staff: 'rq.isStaffAsk', agent: 'rq.isAgentAsk' }[kind] || 'rq.isClientAsk'))) return;
      b.disabled = true;
      try {
        await api('/requests/sender', { body: { id, kind } });
        await ctx.reload();
      } catch (err) {
        b.disabled = false;
        window.alert(t(err.code === 'no_contact' ? 'rq.senderNoContact' : 'rq.failed'));
      }
    }

    function onClick(event) {
      const el = event.target;
      const pick = (sel) => el.closest(sel);
      let b;
      if (pick('[data-rq-close]')) { dialogEl().close(); return true; }
      if ((b = pick('[data-rq-site-open]'))) {
        const id = Number(b.dataset.rqSiteOpen);
        if (reqById(id)) openMode('card', id); else { st.q = `#${id}`; ctx.rerender(); }
        return true;
      }
      if (taskClick(el)) return true;
      if ((b = pick('[data-rq-card]')) && !pick('button, a')) { openMode('card', b.dataset.rqCard); return true; }
      if ((b = pick('[data-rq-sn-offer]'))) {
        const r = reqById(b.dataset.rqSnOffer);
        if (r?.deal?.snatched?.offer) { if (dialogEl().open) dialogEl().close(); ctx.openChatDraft(r.id, r.deal.snatched.offer); }
        return true;
      }
      if ((b = pick('[data-rq-book]'))) { const r = reqById(b.dataset.rqBook); if (r) bookThis(r); return true; }
      if ((b = pick('[data-rq-book-other]'))) { const r = reqById(b.dataset.rqBookOther); if (r) bookOther(r); return true; }
      if ((b = pick('[data-rq-pick]'))) { const r = reqById(st.id); if (r) { dialogEl().close(); ctx.openBooking(bookingPrefill(r, Number(b.dataset.rqPick), st.options?.client)); } return true; }
      if ((b = pick('[data-rq-confirm]'))) { const r = reqById(b.dataset.rqConfirm); if (r) openConfirm(r); return true; }
      if (pick('[data-rq-send]')) { send(); return true; }
      if ((b = pick('[data-rq-issue]'))) { const r = reqById(b.dataset.rqIssue); if (r) issue(r); return true; }
      if ((b = pick('[data-rq-lose]'))) { openMode('lost', b.dataset.rqLose); return true; }
      // «❌ Отказ (клиент не пришёл)» — то же окно отказа, причина уже выбрана
      if ((b = pick('[data-rq-resolve]'))) { b.disabled = true; setStage(Number(b.dataset.rqResolve), 'done'); return true; }
      if ((b = pick('[data-rq-sender]'))) { markSender(b, Number(b.dataset.id), b.dataset.rqSender); return true; }
      // «🏢 В B2B» — как перетащить в колонку «🏢 B2B» (то же окно подтверждения)
      if ((b = pick('[data-rq-b2b]'))) { openMode('move', b.dataset.rqB2b, { stage: 'b2b' }); return true; }
      if ((b = pick('[data-rq-reopen]'))) { openMode('move', b.dataset.rqReopen, { stage: 'work', reopen: true }); return true; }
      if (pick('[data-rq-move-do]')) { setStage(st.id, st.stage, st.reopen ? { reopen: true } : {}); return true; }
      if (pick('[data-rq-move-now]')) { const r = reqById(st.id); if (r) { if (st.stage === 'rent') issue(r); else bookOther(r); } return true; }
      if (pick('[data-rq-move-link]')) { openLinks(st.id); return true; }
      if ((b = pick('[data-rq-link]'))) { openLinks(b.dataset.rqLink); return true; }
      if ((b = pick('[data-rq-link-pick]'))) { linkCall({ id: st.id, ref: b.dataset.rqLinkPick }); return true; }
      if ((b = pick('[data-rq-ask]'))) { b.disabled = true; linkCall({ id: Number(b.dataset.id), ref: b.dataset.ref, answer: b.dataset.rqAsk }); return true; }
      if ((b = pick('[data-rq-unlink]'))) { if (window.confirm(t('rq.unlinkAsk'))) linkCall({ id: Number(b.dataset.rqUnlink), ref: b.dataset.ref, off: true }); return true; }
      if ((b = pick('[data-rq-contract]'))) { if (dialogEl().open) dialogEl().close(); ctx.openContract(Number(b.dataset.rqContract)); return true; }
      if (pick('[data-rq-old]')) { st.showOld = true; ctx.rerender(); return true; }
      if ((b = pick('[data-rq-sort]'))) {
        st.sort = b.dataset.rqSort;
        try { localStorage.setItem(SORT_KEY, st.sort); } catch { /* без памяти — до перезагрузки */ }
        ctx.rerender();
        return true;
      }
      if (pick('[data-rq-search-clear]')) { st.q = ''; ctx.rerender(); return true; }
      // Телефон: плитка этапа — заявки этапа; та же плитка ещё раз — обратно к «Важному»
      if ((b = pick('[data-rq-tile]'))) { st.tile = st.tile === b.dataset.rqTile ? null : b.dataset.rqTile; ctx.rerender(); return true; }
      return false;
    }

    function onSubmit(event) {
      if (taskSubmit(event)) return true;
      const siteForm = event.target.closest?.('[data-rq-site-form]');
      if (siteForm) { event.preventDefault(); createFromCode(siteForm); return true; }
      const form = event.target.closest?.('[data-rq-lost-form]');
      if (!form) return false;
      event.preventDefault();
      setStage(st.id, 'lost', { reason: form.elements.reason.value, note: form.elements.note.value });
      return true;
    }

    /* ------------------------------------- Перетаскивание (компьютер) */

    function bindDrag() {
      document.addEventListener('dragstart', (e) => {
        const task = e.target.closest?.('[data-rq-task]');
        const c = task || e.target.closest?.('[data-rq-card]');
        if (!c) return;
        st.dragTask = Boolean(task);
        st.drag = Number(task ? task.dataset.rqTask : c.dataset.rqCard);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(st.drag));
        c.classList.add('is-drag');
      });
      document.addEventListener('dragend', (e) => {
        e.target.closest?.('[data-rq-card], [data-rq-task]')?.classList.remove('is-drag');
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
        const stage = col.dataset.rqCol;
        if (st.dragTask) {
          const x = taskById(st.drag);
          st.drag = null;
          if (!x || x.stage === stage) return;
          // Внутренняя заявка: только «новая», «в работе», «выполнена», «отменена»
          if (!TASK_COLS.includes(stage)) { ctx.flash(t('rt.noSuchStage')); return; }
          if (stage === 'done' || stage === 'lost') Object.assign(st, { mode: stage === 'done' ? 'taskDone' : 'taskCancel', id: x.id, msg: null, busy: false });
          else Object.assign(st, { mode: 'taskMove', id: x.id, stage, msg: null, busy: false });
          paint();
          return;
        }
        const r = reqById(st.drag);
        st.drag = null;
        if (!r || r.stage === stage) return;
        if (stage === 'lost') openMode('lost', r.id);
        else openMode('move', r.id, { stage, reopen: false });
      });
    }
    bindDrag();

    /** Новая внутренняя заявка окном (из «Игры»): prefill { assigneeEmail, onSaved } */
    function newTask(prefill = {}) {
      Object.assign(st, { mode: 'taskNew', id: null, msg: null, busy: false, prefill });
      paint();
      const form = dialogEl().querySelector('[data-rt-form] [name="title"]');
      if (form) setTimeout(() => form.focus(), 50);
    }

    return { stagePill, cardBlock, board, phone, setTile: (k) => { st.tile = k || null; }, taskCard, onClick, onSubmit, onInput, afterRender, openCard: (id) => openMode('card', id), newTask, overdue, arrange, tools, orderMark, searching,
      siteBlock, setSearch: (q) => { st.q = String(q || ''); st.tile = null; }, has: (id) => Boolean(reqById(id)) };
  }

  window.STAFF_REQCRM = { create };
})();
