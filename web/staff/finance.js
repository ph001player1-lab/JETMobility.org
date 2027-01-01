/*
 * Вкладка «Финансы» — только просмотр и только на русском (так решил владелец).
 * Данные: отчёты рабочей группы WhatsApp (журнал) и — для расходов и сверки —
 * загруженная «Касса» из WS. Суммы в батах, другие валюты — по курсу дня.
 * Сверху: 4 главные цифры, валюта в кассе (последний отчёт бухгалтера), сверка с бухгалтером
 * за день или период — парами: отчёт бухгалтера, рабочая группа и портал, что бухгалтер внесла
 * сама; отметки «сверено» за день и месяц. Ниже — разделы за период: сводка, касса, залоги,
 * долги клиентов, машины, расходы, прогноз, сверка с WS, деньги в отчётах. Скидки — из договоров («Документы»):
 * какие сделки со скидкой, причина, кто дал и кто одобрил.
 */
(function () {
  'use strict';

  const DAY_MS = 86400000;
  const PRESETS = [['today', trRu('Сегодня')], ['week', trRu('7 дней')], ['month', trRu('Этот месяц')], ['lastMonth', trRu('Прошлый месяц')], ['d30', trRu('30 дней')], ['d90', trRu('90 дней')], ['year', trRu('С начала года')]];
  const KIND = {
    booking: trRu('Бронь'), issue: trRu('Выдача'), return: trRu('Возврат'), extension: trRu('Продление'), payment: trRu('Оплата'), changed: trRu('Замена'), pickup_task: trRu('Забрать (задание)')
  };
  const MONTHS = [trRu('январь'), trRu('февраль'), trRu('март'), trRu('апрель'), trRu('май'), trRu('июнь'), trRu('июль'), trRu('август'), trRu('сентябрь'), trRu('октябрь'), trRu('ноябрь'), trRu('декабрь')];
  const SECTIONS = [['recon', trRu('Сверка с бухгалтером')], ['rent', trRu('Сверка аренд')], ['sum', trRu('Сводка')], ['disc', trRu('Скидки')], ['cash', trRu('Касса')], ['ai', trRu('ИИ-касса')], ['dep', trRu('Залоги')], ['debt', trRu('Долги')], ['cars', trRu('Машины')], ['exp', trRu('Расходы')], ['fc', trRu('Прогноз')], ['ws', trRu('Сверка')]];
  const ERRORS = {
    not_cashbook: trRu('Это не выгрузка «Касса» из WS: нужен файл .xlsx с колонками «Дата», «Назначение платежа», «Приход», «Расход».'),
    admin_only: trRu('Это может только админ.'),
    owner_or_admin_only: trRu('Одобрить скидку может только владелец или админ.'),
    already_decided: trRu('По этой скидке уже решили.'),
    already_reviewed: trRu('Эту скидку уже разобрали.'),
    bad_amount: trRu('Впишите сумму доплаты.'),
    body_too_large: trRu('Файл слишком большой (больше 20 МБ).'),
    bad_file: trRu('Нужно фото (JPG, PNG), PDF или таблица Excel (.xlsx) отчёта.'),
    owner_only: trRu('Это может только владелец или админ.'),
    check_not_allowed: trRu('Отмечать «сверено» может финансист, владелец или админ.'),
    bad_key: trRu('Нельзя отметить день или месяц, который ещё не наступил.')
  };
  // Сверка с отчётом бухгалтера: статьи
  const RECON_KEYS = { revenue: trRu('Выручка (аренда и услуги)'), prepaid: trRu('Предоплаты броней'), depositsIn: trRu('Залоги — взяли'), depositsOut: trRu('Залоги — вернули'), expenses: trRu('Расходы') };
  // Журнал денег: метка строки (есть в обоих чатах, только в одном…)
  const J_STATUS = {
    ok: [trRu('✓ есть в обоих'), 'fin-ok'], diff: [trRu('≠ суммы разные'), 'fin-less'], only_group: [trRu('⚠ только в группе'), 'fin-less'], only_acc: [trRu('⚠ только у бухгалтера'), 'fin-less'],
    other_day: [trRu('↔ другим днём'), 'fin-ok'], typo: [trRu('≈ опечатка в номере?'), 'fin-less'], info: [trRu('ℹ не выручка'), 'fin-ok'], off_cash: [trRu('↗ не через кассу'), 'fin-ok'], no_report: [trRu('отчёта бухгалтера нет'), 'fin-ok']
  };
  // Деньги мимо кассы бухгалтера: счёт, на который пришёл перевод (server/src/moneyWays.js)
  const WAY_ACCOUNT = { alexey: trRu('Счёт Алексея'), company: trRu('Счёт компании'), other: trRu('Получил другой человек'), unknown: trRu('Перевод, кому — не указано') };
  const J_BAD = new Set(['diff', 'only_group', 'only_acc', 'typo']);
  const RECON_SELF = {
    income_sum: (x) => `${trRu('Приход в отчёте не сходится: касса на начало + строки')} = ${x.expected}, ${trRu('в итоговой строке')} ${x.actual}.`,
    expenses_sum: (x) => `${trRu('Расходы в отчёте не сходятся: сумма строк')} ${x.expected}, ${trRu('в итоговой строке')} ${x.actual}.`,
    returned_sum: (x) => `${trRu('Возвраты в отчёте не сходятся: сумма строк')} ${x.expected}, ${trRu('в итоговой строке')} ${x.actual}.`,
    closing: (x) => `${trRu('Итог дня (Total) не сходится: должно быть')} ${x.expected}, ${trRu('в отчёте')} ${x.actual}.`,
    vault_chain: (x) => `${trRu('Касса на начало дня')} (${x.actual}) ${trRu('не равна итогу прошлого дня')} (${x.expected}).`
  };
  const RECON_MSG = { waiting_file: trRu('⏳ ждём файл'), pending: trRu('🔁 разбирается'), parsed: trRu('✓ отчёт'), not_report: trRu('не отчёт'), note: trRu('сообщение'), error: trRu('⚠ не разобрался'), ignored: trRu('🚫 не учитывается'), deleted: trRu('удалено') };
  const TEMPLATES = {
    expense: 'Expense: 1,200 THB — Fuel — Honda ADV350 #5951 (cash)',
    handover: 'Cash handover: 20,000 THB to @Alexey'
  };

  function create(ctx) {
    const { api, esc } = ctx;
    const st = {
      preset: 'month', data: null, failed: false, loading: false, sort: 'revenue', opsAll: false, upload: null,
      wsOnlyAll: false, groupOnlyAll: false, debtsAll: false, withheldAll: false, loansOpen: false, loansMsg: null,
      disc: null, discAll: false, discMsg: null, receipts: null, receiptsAll: false, ai: null, aiAll: false, aiNoMoney: false, aiPortalAll: false,
      now: null, agOpen: null, agMsg: null,
      // Запросы выплаты комиссии агентам: список, открытая форма (id запроса и как закрыть), поля, фото чека
      ap: null, apOpen: null, apHow: null, apForm: { amount: '', method: 'transfer', note: '' }, apPhoto: null, apMsg: null, apBusy: false
    };
    // Сверка с бухгалтером: свой период (день, неделя, месяц, свои даты) и выбранный день
    const rc = {
      mode: 'day', day: null, from: null, to: null, cFrom: null, cTo: null, data: null, j: null, loading: false, seqR: 0, seqJ: 0,
      view: 'pairs', onlyBad: false, msg: null,
      // «Закрытие дня»: данные выбранного дня, черновики выбора по дням, сообщение
      c: null, cd: {}, cMsg: null
    };

    // Daily Report бухгалтера — первым блоком (findaily.js)
    const daily = window.STAFF_FIN_DAILY ? window.STAFF_FIN_DAILY.create({ ...ctx, send: (...a) => send(...a), onSaved: () => loadRecon() }) : null;
    // «🔎 Сверка аренд» — свой месяц (finrent.js)
    const rent = window.STAFF_FIN_RENT ? window.STAFF_FIN_RENT.create(ctx) : null;
    // «💼 Баланс и денежный поток» — владелец и админ (finbalance.js)
    const bal = window.STAFF_FIN_BALANCE ? window.STAFF_FIN_BALANCE.create(ctx) : null; // сам решает по роли при каждом показе
    // «🏦 Счета» — владелец и админ; бухгалтеру — только приходы (finaccounts.js)
    const acc = window.STAFF_FIN_ACCOUNTS ? window.STAFF_FIN_ACCOUNTS.create({ ...ctx, onSaved: () => { bal?.load(); loadNow(); } }) : null;
    // «📈 Инвесторы» — владелец и админ (investor.js)
    const inv = window.STAFF_INVESTOR ? window.STAFF_INVESTOR.finance(ctx) : null;

    // Даты и числа — всегда по-русски, время по Бангкоку
    const fmtNum = new Intl.NumberFormat(window.STAFF_LOCALE || 'ru-RU', { maximumFractionDigits: 0 });
    const fmtDate = new Intl.DateTimeFormat(window.STAFF_LOCALE || 'ru-RU', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short' });
    const fmtDateTime = new Intl.DateTimeFormat(window.STAFF_LOCALE || 'ru-RU', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const num = (n) => fmtNum.format(Math.round(n || 0));
    const baht = (n) => `${num(n)} ฿`;
    const day = (iso) => (iso ? fmtDate.format(new Date(iso.length === 10 ? `${iso}T12:00:00+07:00` : iso)) : '—');
    // Конец окна — граница «до» (полночь следующего дня): показываем предыдущий день
    const dayEnd = (iso) => (iso ? day(new Date(Date.parse(iso) - 60000).toISOString()) : '—');
    const when = (iso) => (iso ? fmtDateTime.format(new Date(iso)) : '—');
    const monthName = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
    const money = (currencies) => Object.entries(currencies || {}).map(([c, v]) => `${num(v)} ${c}`).join(' · ');
    const plates = (list) => (list || []).map((p) => `<span class="plate">#${esc(p)}</span>`).join(' ');
    const signed = (n) => `${n > 0 ? '+' : ''}${num(n)}`;
    const diffCell = (ws, group) => {
      const d = ws - group;
      const cls = Math.abs(d) < 500 ? 'fin-ok' : d > 0 ? 'fin-more' : 'fin-less';
      return `<td class="fin-num ${cls}">${esc(signed(d))}</td>`;
    };
    const journalLink = (plate, label = trRu('в журнале')) => (ctx.can('journal.view') && plate
      ? ` <button type="button" class="link jr-small" data-problem="journal" data-q="${esc(plate)}">${esc(label)}</button>` : '');
    const showAll = (key, count, limit) => (count > limit && !st[key] ? `<button type="button" class="btn btn--small" data-fin-all="${key}">${trRu('Показать все')} (${count})</button>` : '');

    const bkk = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
    function range(preset) {
      const now = Date.now();
      const today = bkk(now);
      const monthStart = `${today.slice(0, 8)}01`;
      if (preset === 'today') return [today, today];
      if (preset === 'week') return [bkk(now - 6 * DAY_MS), today];
      if (preset === 'd30') return [bkk(now - 29 * DAY_MS), today];
      if (preset === 'd90') return [bkk(now - 89 * DAY_MS), today];
      if (preset === 'year') return [`${today.slice(0, 4)}-01-01`, today];
      if (preset === 'lastMonth') {
        const lastEnd = bkk(Date.parse(`${monthStart}T00:00:00Z`) - DAY_MS);
        return [`${lastEnd.slice(0, 8)}01`, lastEnd];
      }
      return [monthStart, today];
    }

    /** Кассы и итоги баланса сейчас (плитки сверху) */
    function loadNow() {
      st.nowAt = Date.now();
      api('/finance/now').then((x) => { st.now = x; ctx.rerender(); }).catch(() => null);
    }

    /** Раз в 5 секунд, пока вкладка открыта: плитки — раз в минуту, как в «Игре» (цифры не расходятся) */
    function tick() {
      if (document.hidden || !st.nowAt || Date.now() - st.nowAt < 60000) return;
      loadNow();
    }

    /** Вкладка открылась: кассы, сверка с бухгалтером (сегодня — если день не выбирали) и разделы за период */
    function load() {
      daily?.load();
      rent?.load();
      bal?.load();
      acc?.load();
      inv?.load();
      loadNow();
      loadAgentPay();
      loadRecon();
      return loadPeriod();
    }

    function loadAgentPay() {
      return api('/agent/payout/requests').then((x) => { st.ap = x; ctx.rerender(); }).catch(() => { st.ap = null; });
    }

    async function loadPeriod() {
      const [from, to] = range(st.preset);
      st.loading = true;
      ctx.rerender();
      try {
        const [data, disc, receipts, ai] = await Promise.all([api(`/finance?from=${from}&to=${to}`), api(`/discounts?from=${from}&to=${to}`).catch(() => null),
          api(`/expenses?from=${from}&to=${to}`).catch(() => null), api(`/finance/ai-log?from=${from}&to=${to}`).catch(() => null)]);
        st.data = data;
        st.ai = ai;
        st.disc = disc;
        st.receipts = receipts;
        st.failed = false;
      } catch (err) {
        st.failed = ERRORS[err.code] || trRu('Не удалось загрузить данные. Обновите страницу.');
      }
      st.loading = false;
      ctx.rerender();
    }

    async function send(path, body, type) {
      const response = await fetch(`/api/staff${path}`, {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': type }, body
      });
      const r = await response.json().catch(() => ({}));
      if (!response.ok) throw Object.assign(new Error(r.error), { code: r.error, detail: r.detail || '' });
      return r;
    }

    async function uploadCashbook(file) {
      if (!file) return;
      st.upload = { kind: 'busy', text: trRu('Загружаем кассу…') };
      ctx.rerender();
      try {
        const r = await send('/finance/cashbook', file, 'application/octet-stream');
        await load();
        const h = r.history;
        st.upload = { kind: 'ok', text: `✓ ${trRu('Загружено строк:')} ${num(r.all)} (${day(h.from)} — ${day(h.to)}). ${trRu('Аналитик видит их все.')} ${trRu('В расчётах — только по')} ${day(r.to || r.coveredTo)}: ${trRu('дальше деньги считают по порталу и группе.')}` };
        ctx.rerender();
      } catch (err) {
        st.upload = { kind: 'error', text: ERRORS[err.code] || trRu('Не удалось загрузить файл.') };
        ctx.rerender();
      }
    }

    async function saveLoans(text) {
      try {
        const r = await send('/finance/loans', JSON.stringify({ text }), 'application/json');
        st.loansOpen = false;
        await load();
        st.loansMsg = { kind: 'ok', text: `✓ ${trRu('Сохранено машин с кредитом:')} ${(r.loanList || []).length || Object.keys(r.loans).length}.` };
        ctx.rerender();
      } catch (err) {
        st.loansMsg = { kind: 'error', text: ERRORS[err.code] || trRu('Не удалось сохранить.') };
        ctx.rerender();
      }
    }

    const tile = (label, value, hint, tone = '') => `
      <div class="stat fin-tile${tone ? ` fin-tile--${tone}` : ''}">
        <div class="stat__label">${esc(label)}</div>
        <div class="stat__value">${esc(value)}</div>
        ${hint ? `<div class="muted jr-small">${esc(hint)}</div>` : ''}
      </div>`;
    const section = (id, title, body, intro = '') => `
      <section class="card fin-sec" id="fin-${id}"><h3>${esc(title)}</h3>${intro ? `<p class="muted jr-small">${intro}</p>` : ''}${body}</section>`;
    const status = (msg) => (msg ? `<p class="md-status is-${msg.kind === 'error' ? 'error' : 'ok'}" role="status">${esc(msg.text)}</p>` : '');
    const template = (key) => `<pre class="fin-template">${esc(TEMPLATES[key])}</pre>`;

    /* ------------------------------------------------------- Скидки */

    async function decide(id, approve) {
      try {
        await send('/discounts/decide', JSON.stringify({ id, approve }), 'application/json');
        st.discMsg = { kind: 'ok', text: approve ? trRu('✓ Скидка одобрена.') : trRu('✓ Скидка отклонена: в договоре снова цена по прайсу.') };
      } catch (err) {
        st.discMsg = { kind: 'error', text: ERRORS[err.code] || trRu('Не удалось сохранить решение.') };
      }
      await load();
    }

    /** «Вне прайса»: ✅ Ок или 💰 Взять доплату (сумма, комментарий) */
    async function review(id, action, thb, note) {
      try {
        await send('/discounts/review', JSON.stringify({ id, action, thb, note }), 'application/json');
        st.discMsg = { kind: 'ok', text: action === 'ok' ? trRu('✓ Отмечено: проверено.') : trRu('✓ Задача на доплату отправлена.') };
        st.chargeOpen = null;
      } catch (err) {
        st.discMsg = { kind: 'error', text: ERRORS[err.code] || trRu('Не удалось сохранить решение.') };
      }
      await load();
    }

    /** «Предоплата ниже правил»: ✅ Ок (агенту — Одобрить) или 💳 Взять предоплату (сумма, комментарий) */
    async function prepayReview(id, action, thb, note) {
      try {
        await send('/prepay/review', JSON.stringify({ id, action, thb, note }), 'application/json');
        st.discMsg = { kind: 'ok', text: action === 'ok' ? trRu('✓ Отмечено: проверено.') : trRu('✓ Задача взять предоплату отправлена.') };
        st.ppOpen = null;
      } catch (err) {
        const own = { bad_amount: trRu('Впишите сумму предоплаты.'), unknown_review: trRu('Эта бронь уже не ждёт решения.'), already_reviewed: trRu('Эту бронь уже разобрали.') };
        st.discMsg = { kind: 'error', text: own[err.code] || ERRORS[err.code] || trRu('Не удалось сохранить решение.') };
      }
      await load();
    }

    const DISC_STATUS = { pending: trRu('⏳ ждёт одобрения'), approved: trRu('дана'), rejected: trRu('отклонена') };
    // «Вне прайса»: что решили владелец или админ
    const reviewText = (x) => {
      if (x.review === 'open') return `<div class="jr-small">💸 ${trRu('вне прайса, не проверено')}</div>`;
      if (x.review === 'ok') return `<div class="muted jr-small">✅ ${trRu('проверено')}${x.reviewBy ? `: ${esc(x.reviewBy)}` : ''}</div>`;
      if (x.review === 'charge') {
        const c = x.charge || {};
        return `<div class="jr-small">💰 ${trRu('доплата')} ${esc(baht(c.thb))}${c.doneAt ? ` · ✓ ${trRu('внесена')} ${esc(baht(c.paid))}` : ` · ${trRu('ждём')}`}</div>`;
      }
      return '';
    };
    const discKind = (x) => (x.kind === 'percent' ? `${x.value}%` : x.kind === 'amount' ? `−${baht(x.value)}` : `${trRu('своя цена')} ${baht(x.value)}`);
    // Скидка брони агента — номер операции, без ссылки на договор
    const contractLink = (x) => (ctx.openContract && x.docId ? `<button type="button" class="link" data-fin-contract="${x.docId}">${esc(x.number || trRu('договор'))}</button>` : esc(x.number || ''));

    function renderDiscounts() {
      const d = st.disc;
      if (!d) return '';
      const pending = d.pending.length ? `<div class="fin-disc-wait"><h4>⏳ ${trRu('Ждут одобрения')} (${d.pending.length})</h4><ul class="fin-ops">${d.pending.map((x) => `<li>
          <div><b>−${esc(x.percent)}%</b> (${esc(discKind(x))}) · ${contractLink(x)} · ${esc(x.client || '—')} ${x.plate ? `<span class="plate">#${esc(x.plate)}</span>` : ''}</div>
          <div class="fin-op__money">${esc(baht(x.base))} → ${esc(baht(x.final))} · ${trRu('причина:')} ${esc(x.reason)}${x.comment ? ` — «${esc(x.comment)}»` : ''}</div>
          <div class="muted jr-small">${trRu('запросил(а)')} ${esc(x.by || '—')} · ${esc(when(x.at))}</div>
          ${d.canApprove ? `<div class="fin-disc-btns"><button type="button" class="btn btn--small btn--primary" data-fin-decide="${x.id}:1">✅ ${trRu('Одобрить')}</button> <button type="button" class="btn btn--small" data-fin-decide="${x.id}:0">❌ ${trRu('Отклонить')}</button></div>` : ''}
        </li>`).join('')}</ul></div>` : '';
      // «Вне прайса» — владельцу и админу: скидки больше порога и «Свои», выдать их можно было сразу
      const offPrice = d.offPrice?.length ? `<div class="fin-disc-wait"><h4>💸 ${trRu('Вне прайса')} (${d.offPrice.length})</h4><ul class="fin-ops">${d.offPrice.map((x) => `<li>
          <div><b>−${esc(x.percent)}%</b> · ${contractLink(x)} · ${esc(x.client || '—')} ${x.plate ? `<span class="plate">#${esc(x.plate)}</span>` : ''}</div>
          <div class="fin-op__money">${esc(baht(x.base))} → <b>${esc(baht(x.final))}</b> · ${trRu('причина:')} ${esc(x.reason)}${x.comment ? ` — «${esc(x.comment)}»` : ''}</div>
          <div class="muted jr-small">${trRu('дал(а)')} ${esc(x.by || '—')} · ${esc(when(x.at))}</div>
          <div class="fin-disc-btns"><button type="button" class="btn btn--small btn--primary" data-fin-review="${x.id}">✅ ${trRu('Ок')}</button> <button type="button" class="btn btn--small" data-fin-chargeopen="${x.id}">💰 ${trRu('Взять доплату')}</button></div>
          ${st.chargeOpen === x.id ? `<div class="fin-charge" data-fin-chargeform="${x.id}">
            <label class="field"><span>${trRu('Сколько доплатить, ฿')}</span><input class="search" name="chargeThb" inputmode="numeric" autocomplete="off" data-nodraft></label>
            <label class="field"><span>${trRu('Комментарий')}</span><input class="search" name="chargeNote" maxlength="300" autocomplete="off" data-nodraft></label>
            <p class="muted jr-small">${esc(x.by || '—')} ${trRu('получит задачу «взять доплату». Она закроется сама, когда доплату внесут через «＋ Операция»: «Приход» или доплата при «Возврате».')}</p>
            <button type="button" class="btn btn--small btn--primary" data-fin-charge="${x.id}">💰 ${trRu('Попросить доплату')}</button></div>` : ''}
        </li>`).join('')}</ul></div>` : '';
      // «Предоплата ниже правил» — владельцу и админу: бронь уже стоит; агент вне офиса ждёт решения
      const prepay = d.prepay?.length ? `<div class="fin-disc-wait"><h4>💳 ${trRu('Предоплата ниже правил')} (${d.prepay.length})</h4><ul class="fin-ops">${d.prepay.map((x) => `<li>
          <div><b>${trRu('бронь')} #${esc(x.opId)}</b> · ${esc(x.client || '—')} ${x.plate ? `<span class="plate">#${esc(x.plate)}</span>` : ''} · ${esc(day(x.from))}–${esc(day(x.to))}${x.agent && x.state === 'ask' ? ` · <b>⏳ ${trRu('ждёт решения')}</b>` : ''}</div>
          <div class="fin-op__money">${trRu('по правилам')} ${esc(baht(x.standard))} → ${trRu('взяли')} <b>${esc(baht(x.paid))}</b>${x.season ? ` · ${esc(trRu(x.season))}` : ''}${x.reason ? ` · ${trRu('причина:')} ${esc(trRu(x.reason))}` : ''}${x.comment ? ` — «${esc(x.comment)}»` : ''}</div>
          <div class="muted jr-small">${trRu('оформил(а)')} ${esc(x.by || '—')} · ${esc(when(x.at))}</div>
          <div class="fin-disc-btns"><button type="button" class="btn btn--small btn--primary" data-fin-ppok="${x.id}">✅ ${x.state === 'ask' ? trRu('Одобрить') : trRu('Ок')}</button> <button type="button" class="btn btn--small" data-fin-ppopen="${x.id}">💳 ${trRu('Взять предоплату')}</button></div>
          ${st.ppOpen === x.id ? `<div class="fin-charge" data-fin-ppform="${x.id}">
            <label class="field"><span>${trRu('Сколько взять, ฿')}</span><input class="search" name="ppThb" inputmode="numeric" autocomplete="off" value="${esc(Math.max(0, (x.standard || 0) - (x.paid || 0)) || '')}" data-nodraft></label>
            <label class="field"><span>${trRu('Комментарий')}</span><input class="search" name="ppNote" maxlength="300" autocomplete="off" data-nodraft></label>
            <p class="muted jr-small">${esc(x.by || '—')} ${trRu('получит задачу «взять предоплату». Деньги вносят через «＋ Операция» → «Приход» на эту технику.')}</p>
            <button type="button" class="btn btn--small btn--primary" data-fin-pptake="${x.id}">💳 ${trRu('Попросить взять предоплату')}</button></div>` : ''}
        </li>`).join('')}</ul></div>` : '';
      const charges = d.charges?.length ? `<div class="fin-disc-wait"><h4>💰 ${trRu('Ждём доплату')} (${d.charges.length})</h4><ul class="fin-ops">${d.charges.map((x) => `<li>
          <div><b>${esc(baht(x.charge?.thb))}</b> · ${contractLink(x)} · ${esc(x.client || '—')} ${x.plate ? `<span class="plate">#${esc(x.plate)}</span>` : ''}</div>
          <div class="muted jr-small">${trRu('попросил(а)')} ${esc(x.reviewBy || '—')} · ${esc(when(x.reviewAt))}${x.charge?.task ? ` · T-${esc(x.charge.task)}` : ''} · ${trRu('взять должен(на)')} ${esc(x.by || '—')}</div>
        </li>`).join('')}</ul></div>` : '';
      const t = d.totals;
      const tiles = `<div class="stats fin-tiles">
        ${tile(trRu('Сделок со скидкой'), num(t.count), trRu('кроме отклонённых'))}
        ${tile(trRu('Скидок на сумму'), baht(t.off), t.base ? `${Math.round((t.off / t.base) * 1000) / 10}% ${trRu('от цены по прайсу')}` : '')}
      </div>`;
      const groupTable = (title, head, rows) => (rows.length ? `<h4>${esc(title)}</h4><div class="table-wrap"><table class="fin-table">
        <thead><tr><th>${esc(head)}</th><th class="fin-num">${trRu('Сделок')}</th><th class="fin-num">${trRu('Скидка')}</th></tr></thead>
        <tbody>${rows.map((r) => `<tr><td>${esc(r.name)}</td><td class="fin-num">${esc(num(r.count))}</td><td class="fin-num">${esc(baht(r.off))}</td></tr>`).join('')}</tbody></table></div>` : '');
      const list = st.discAll ? d.list : d.list.slice(0, 20);
      const deals = d.list.length ? `<h4>${trRu('Сделки со скидкой')}</h4><div class="table-wrap"><table class="fin-table fin-table--wide fin-table--stack">
        <thead><tr><th>${trRu('Когда')}</th><th>${trRu('Договор')}</th><th>${trRu('Клиент и техника')}</th><th class="fin-num">${trRu('По прайсу')}</th><th class="fin-num">${trRu('Итог')}</th><th>${trRu('Скидка')}</th><th>${trRu('Причина')}</th><th>${trRu('Кто дал')}</th><th>${trRu('Решение')}</th></tr></thead>
        <tbody>${list.map((x) => `<tr>
          <td data-label="${trRu('Когда')}">${esc(when(x.at))}</td>
          <td data-label="${trRu('Договор')}">${contractLink(x)}</td>
          <td data-label="${trRu('Клиент')}">${esc(x.client || '—')} ${x.plate ? `<span class="plate">#${esc(x.plate)}</span>` : ''}<div class="muted jr-small">${esc(x.model || '')}</div></td>
          <td class="fin-num" data-label="${trRu('По прайсу')}">${esc(num(x.base))}</td>
          <td class="fin-num" data-label="${trRu('Итог')}"><b>${esc(num(x.final))}</b></td>
          <td data-label="${trRu('Скидка')}"><b>−${esc(x.percent)}%</b><div class="muted jr-small">${esc(discKind(x))}</div></td>
          <td data-label="${trRu('Причина')}">${esc(x.reason)}${x.comment ? `<div class="muted jr-small">«${esc(x.comment)}»</div>` : ''}</td>
          <td data-label="${trRu('Кто дал')}">${esc(x.by || '—')}</td>
          <td data-label="${trRu('Решение')}">${esc(DISC_STATUS[x.status] || x.status)}${x.decidedBy ? `<div class="muted jr-small">${esc(x.decidedBy)}${x.decidedVia ? ` · ${esc({ portal: trRu('портал'), telegram: 'Telegram', whatsapp: 'WhatsApp' }[x.decidedVia] || x.decidedVia)}` : ''}</div>` : ''}${reviewText(x)}</td>
        </tr>`).join('')}</tbody></table></div>${showAll('discAll', d.list.length, 20)}` : ('<p class="muted">' + trRu('За этот период скидок не было.') + '</p>');
      return section('disc', trRu('Скидки'), `${status(st.discMsg)}${offPrice}${prepay}${charges}${pending}${tiles}${groupTable(trRu('По причинам'), trRu('Причина'), d.byReason)}${groupTable(trRu('Кто давал'), trRu('Сотрудник'), d.byStaff)}${deals}`,
        `${trRu('Скидки из договоров («Документы») и броней. Скидка ничего не держит: выдать можно сразу. Больше')} ${esc(d.settings.approvePct)}% ${trRu('и «Свои» — в списке «Вне прайса» у владельца и админа. Агент больше')} ${esc(d.settings.agentPct ?? 10)}% — ${trRu('с одобрения владельца или админа.')}`);
    }

    /* ------------------------------------------------------- 1. Сводка */

    function renderSummary(d) {
      const s = d.summary;
      const p = d.profit;
      const partial = d.dataFrom && d.dataFrom.slice(0, 10) > d.period.from;
      let expHint = trRu('касса WS, «Expense:» в группе, чеки из «＋ Операция»');
      if (p.expenses === null) expHint = trRu('нет данных: загрузите кассу WS или пишите «Expense:» в группу');
      else if (p.expensesTo && p.expensesTo < p.to) expHint = `${trRu('по кассе WS по')} ${dayEnd(p.expensesTo)}`;
      let profitTone = '';
      if (p.result !== null) profitTone = p.result >= 0 ? 'in' : 'held';
      const tiles = `
        <div class="stats fin-tiles">
          ${tile(trRu('Выручка'), baht(p.revenue), `${trRu('аренда и доп. услуги по отчётам')} (${s.reports})`)}
          ${tile(trRu('Расходы'), p.expenses === null ? '—' : baht(p.expenses), expHint)}
          ${tile(trRu('Прибыль'), p.result === null ? '—' : baht(p.result), p.result === null ? '' : p.investors ? trRu('выручка минус расходы и доля инвесторов {sum}', { sum: baht(p.investors) }) : trRu('выручка минус расходы'), profitTone)}
          ${tile(trRu('Получено денег'), baht(s.moneyIn), `${trRu('с залогами · наличные')} ${baht(s.inCash)} · ${trRu('переводы')} ${baht(s.inTransfer)}`)}
        </div>`;
      const note = partial ? `<p class="muted jr-small">${trRu('Отчёты группы есть с')} ${esc(day(d.dataFrom))} — ${trRu('прибыль считаем с этой даты')} (${esc(day(p.from))} — ${esc(dayEnd(p.to))}).</p>` : '';
      const rows = [
        [trRu('Оплата за аренду'), s.rent, trRu('аренда и продления в отчётах о выдаче, продлении, оплате')],
        [trRu('Оплата за доп. услуги'), s.extras, trRu('доставка, шлемы, детское кресло, бокс, топливо, переработка')],
        [trRu('Предоплата за заявку/бронь'), s.prepaid, trRu('«Booking received» в бронях — войдёт в аренду при выдаче')],
        ...(s.prepaidUsed ? [[trRu('Предоплата стала выручкой'), -s.prepaidUsed, trRu('деньги пришли раньше, при брони: технику выдали или бронь отменили, а предоплата осталась у нас')]] : []),
        ...(s.sold ? [[trRu('Продажа техники'), s.sold, trRu('деньги пришли, но это не выручка от аренды')]] : []),
        ...(s.own ? [[trRu('Свои деньги со счёта в кассу'), s.own, trRu('перевод внутри компании — не выручка')]] : []),
        [trRu('Внесение залога'), d.deposits.taken, trRu('залоги в отчётах о выдаче')],
        [trRu('Возврат залога'), -d.deposits.returned, trRu('возвраты в отчётах о возврате')]
      ];
      const byItem = `<h4>${trRu('По статьям — как в кассе')} WS</h4><div class="table-wrap"><table class="fin-table">
        <thead><tr><th>${trRu('Статья')}</th><th class="fin-num">${trRu('Сумма')}</th></tr></thead>
        <tbody>${rows.map(([label, v, hint]) => `<tr><td><b>${esc(label)}</b><div class="muted jr-small">${esc(hint)}</div></td><td class="fin-num${v < 0 ? ' fin-less' : ''}">${esc(baht(v))}</td></tr>`).join('')}</tbody>
      </table></div>`;
      const months = d.months.length < 2 ? '' : `<h4>${trRu('По месяцам')}</h4><div class="table-wrap"><table class="fin-table fin-table--wide fin-table--stack">
        <thead><tr><th>${trRu('Месяц')}</th><th class="fin-num">${trRu('Аренда')}</th><th class="fin-num">${trRu('Доп. услуги')}</th><th class="fin-num">${trRu('Предоплата')}</th><th class="fin-num">${trRu('Залог внесён')}</th><th class="fin-num">${trRu('Залог возвращён')}</th><th class="fin-num">${trRu('Получено')}</th></tr></thead>
        <tbody>${d.months.map((m) => `<tr><td><b>${esc(monthName(m.month))}</b></td><td class="fin-num" data-label="${trRu('Аренда')}">${esc(num(m.rent))}</td><td class="fin-num" data-label="${trRu('Доп. услуги')}">${esc(num(m.extras))}</td>
          <td class="fin-num" data-label="${trRu('Предоплата')}">${esc(num(m.prepaid))}</td><td class="fin-num" data-label="${trRu('Залог внесён')}">${esc(num(m.depositIn))}</td><td class="fin-num" data-label="${trRu('Залог возвращён')}">${esc(num(m.depositOut))}</td><td class="fin-num" data-label="${trRu('Получено')}"><b>${esc(num(m.moneyIn))}</b></td></tr>`).join('')}</tbody></table></div>`;
      return section('sum', trRu('Сводка'), tiles + note + byItem + months);
    }

    /* -------------------------------------------------------- 2. Касса */

    function renderCash(d) {
      const c = d.cash;
      const t = c.team;
      const rows = c.holders.map((h) => `
        <tr>
          <td><b>${esc(h.name)}</b>${h.lastHandover ? `<div class="muted jr-small">${trRu('сдал(а)')} ${esc(when(h.lastHandover))}</div>` : ''}</td>
          <td class="fin-num" data-label="${trRu('Принял')}">${esc(num(h.received))}</td>
          <td class="fin-num" data-label="${trRu('Выдал')}">${esc(num(h.paidOut))}</td>
          <td class="fin-num" data-label="${trRu('Расходы')}">${esc(num(h.spent))}</td>
          <td class="fin-num" data-label="${trRu('Сдал')}">${esc(num(h.handed))}</td>
          <td class="fin-num" data-label="${trRu('На руках')}">${h.onHand === null ? '<span class="muted">—</span>' : `<b class="${h.onHand > 0 ? 'fin-more' : ''}">${esc(num(h.onHand))}</b>`}</td>
        </tr>`).join('');
      const table = c.holders.length ? `<div class="table-wrap"><table class="fin-table fin-table--wide fin-table--stack">
        <thead><tr><th>${trRu('Сотрудник')}</th><th class="fin-num">${trRu('Принял наличными')}</th><th class="fin-num">${trRu('Выдал (возвраты залогов)')}</th><th class="fin-num">${trRu('Расходы наличными')}</th><th class="fin-num">${trRu('Сдал')}</th><th class="fin-num">${trRu('На руках с последней сдачи')}</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td><b>${trRu('Все вместе')}</b></td><td class="fin-num" data-label="${trRu('Принял')}"><b>${esc(num(t.received))}</b></td><td class="fin-num" data-label="${trRu('Выдал')}"><b>${esc(num(t.paidOut))}</b></td><td class="fin-num" data-label="${trRu('Расходы')}"><b>${esc(num(t.spent))}</b></td><td class="fin-num" data-label="${trRu('Сдал')}"><b>${esc(num(t.handed))}</b></td><td class="fin-num" data-label="${trRu('Остаток за период')}"><b>${esc(num(t.net))}</b></td></tr></tfoot>
      </table></div>` : ('<p class="muted">' + trRu('За период наличных в отчётах нет.') + '</p>');
      const handoverNote = c.handoverReports
        ? ('<p class="muted jr-small">' + trRu('«На руках» — с последнего сообщения «Cash handover» этого сотрудника (считаем, что при сдаче отдают всё). Минус — выдал больше, чем принял (например, залоги из кассы офиса).') + '</p>')
        : st.ai?.balances?.items ? `<p class="muted jr-small">${trRu('Кто что ещё не сдал — список «Наличные: не сдано» в разделе «ИИ-касса» ниже.')}</p>`
        : `<p class="fin-warn">${trRu('«На руках» пока не считается: в группе не пишут, когда сдают кассу. Попросите сотрудников при сдаче писать одной строкой:')}</p>${template('handover')}`;
      const office = c.office ? `<h4>${trRu('Касса офиса по WS (счёт')} Office)</h4>
        <div class="stats fin-tiles">
          ${tile(trRu('Приход наличными'), baht(c.office.in))}
          ${tile(trRu('Расход наличными'), baht(c.office.out))}
          ${tile(trRu('Снято из кассы'), baht(c.office.toOwner), trRu('снятие средств — Алексею'))}
          ${tile(trRu('Остаток за период'), baht(c.office.in - c.office.out - c.office.toOwner + c.office.fromOwner), trRu('приход − расход − снято'))}
        </div>
        <p class="muted jr-small">${trRu('Сравните «Принял наличными — все вместе» по группе')} (${esc(baht(t.received))}) ${trRu('с приходом в кассу офиса по')} WS (${esc(baht(c.office.in))}): ${trRu('большая разница — деньги не внесли в кассу или в группу.')}</p>` : '';
      // Куда поступили деньги: счета как в кассе WS и кто принял
      const accounts = d.accounts.map((a) => `<tr${/Не указано|не указан/.test(a.account) ? ' class="fin-unknown"' : ''}><td><b>${esc(a.account)}</b></td><td class="fin-num">${esc(baht(a.thb))}</td><td class="muted">${esc(money(a.currencies))}</td></tr>`).join('');
      const people = d.receivers.map((r) => `
        <tr${r.name ? '' : ' class="fin-unknown"'}>
          <td><b>${esc(r.name || trRu('Не указано'))}</b>${r.name ? '' : ('<div class="muted jr-small">' + trRu('в отчёте не написано, кто принял — пишите «received in cash by @имя»') + '</div>')}</td>
          <td class="fin-num">${esc(baht(r.thb))}</td><td class="muted">${esc(money(r.currencies))}</td><td class="fin-num muted">${esc(String(r.count))}</td>
        </tr>`).join('');
      const where = d.accounts.length ? `
        <h4>${trRu('Куда поступили деньги — по счетам')}</h4>
        <p class="muted jr-small">${trRu('«Касса» — наличные у сотрудников; Alexey — переводы на счета Алексея по валютам. Вместе с залогами.')}</p>
        <div class="table-wrap"><table class="fin-table fin-table--cash"><thead><tr><th>${trRu('Счёт')}</th><th class="fin-num">${trRu('Сумма')}</th><th>${trRu('По валютам')}</th></tr></thead><tbody>${accounts}</tbody></table></div>
        <h4>${trRu('Кто принял деньги')}</h4>
        <div class="table-wrap"><table class="fin-table fin-table--cash"><thead><tr><th>${trRu('Кто')}</th><th class="fin-num">${trRu('Всего')}</th><th>${trRu('По валютам')}</th><th class="fin-num">${trRu('Отчётов')}</th></tr></thead><tbody>${people}</tbody></table></div>` : '';
      return section('cash', trRu('Касса: наличные у сотрудников'), table + handoverNote + renderAgentCash(c) + office + where,
        trRu('Кто сколько принял наличными и сколько сдал. Остаток «на руках» — самое частое место потерь.'));
    }

    /** Агенты вне офиса: наличные на руках, комиссия, которую оставляют себе, и сколько вернуть в офис */
    function renderAgentCash(c) {
      const list = c.agents || [];
      if (!list.length) return '';
      const cur = (obj) => money(obj) || '0 THB';
      const rows = list.map((a) => {
        const open = c.canAcceptAgent && st.agOpen === a.staffId;
        const form = open ? `<tr><td colspan="6"><form class="fin-agform" data-fin-agcash="${a.staffId}" novalidate>
          <label class="field"><span>${trRu('Сдал в офис')}</span><input class="search" name="amount" inputmode="decimal" value="${esc(a.toOffice.THB ? String(a.toOffice.THB) : '')}"></label>
          <label class="field"><span>${trRu('Валюта')}</span><select class="search" name="currency">${['THB', 'USD', 'EUR', 'RUB'].map((x) => `<option>${x}</option>`).join('')}</select></label>
          <label class="field"><span>${trRu('Оставил себе, ฿')}</span><input class="search" name="kept" inputmode="decimal" value="${esc(a.keep ? String(a.keep) : '')}"></label>
          <label class="field"><span>${trRu('Заметка')}</span><input class="search" name="note" maxlength="300"></label>
          <div class="fin-agform__btns"><button type="submit" class="btn btn--primary btn--small">${trRu('Записать')}</button><button type="button" class="btn btn--small" data-fin-agcancel>${trRu('Отмена')}</button></div>
          <p class="muted jr-small">${trRu('Комиссию оставляют только из батов. Записанная комиссия — это выплата в кабинете агента.')}</p>
        </form></td></tr>` : '';
        const last = a.handovers[0];
        return `<tr>
          <td><b>${esc(a.name)}</b>${last ? `<div class="muted jr-small">${trRu('сдал(а)')} ${esc(when(last.at))}${c.canAcceptAgent ? ` · <button type="button" class="link" data-fin-agdel="${last.id}">${trRu('удалить')}</button>` : ''}</div>` : ''}</td>
          <td class="fin-num" data-label="${trRu('На руках')}">${esc(cur(a.onHand))}</td>
          <td class="fin-num" data-label="${trRu('Комиссия к получению')}">${esc(baht(a.commissionDue))}</td>
          <td class="fin-num" data-label="${trRu('Оставляет себе')}">${esc(baht(a.keep))}</td>
          <td class="fin-num" data-label="${trRu('Вернуть в офис')}"><b class="${Object.keys(a.toOffice).length ? 'fin-more' : ''}">${esc(cur(a.toOffice))}</b></td>
          <td>${c.canAcceptAgent && !open ? `<button type="button" class="btn btn--small" data-fin-agopen="${a.staffId}">💵 ${trRu('Принять')}</button>` : ''}</td>
        </tr>${form}`;
      }).join('');
      return `<h4>${trRu('Агенты вне офиса')}</h4>
        <p class="muted jr-small">${trRu('Агент принимает наличные у клиентов и по умолчанию оставляет себе свою комиссию. «Вернуть в офис» — сколько он должен сдать сейчас.')}</p>
        ${st.agMsg ? `<p class="${st.agMsg.kind === 'ok' ? 'muted' : 'fin-warn'}" role="status">${esc(st.agMsg.text)}</p>` : ''}
        <div class="table-wrap"><table class="fin-table fin-table--wide fin-table--stack">
          <thead><tr><th>${trRu('Агент')}</th><th class="fin-num">${trRu('На руках')}</th><th class="fin-num">${trRu('Комиссия к получению')}</th><th class="fin-num">${trRu('Оставляет себе')}</th><th class="fin-num">${trRu('Вернуть в офис')}</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>`;
    }

    /* ------------------------------------------- Выплаты агентам (запросы из кабинета) */

    const AP_HOW = { transfer: trRu('переведено'), till: trRu('выдано наличными из кассы'), cash: trRu('зачтено из наличных агента'), cancel: trRu('агент отменил'), later: trRu('после окончания аренды'), deal: trRu('выплачено по сделке в «Маркетинге»') };
    const AP_ERR = {
      above_request: 'Больше, чем просил агент.', above_available: 'Больше, чем агенту сейчас причитается (аренду могли сократить или отменить).',
      not_enough_cash: 'У агента на руках меньше наших батов, чем эта сумма.', later_only_advance: '«После окончания аренды» — только для аванса.',
      already_closed: 'Этот запрос уже закрыт.', read_only: 'Закрыть запрос может финансист, владелец или админ.', bad_amount: 'Впишите сумму.'
    };
    const apWhat = (l) => [l.model || '', (l.plates || []).length ? `#${l.plates.join(', #')}` : '', `${day(l.from)} — ${day(l.to)}`].filter(Boolean).join(' · ');

    /**
     * «🤝 Выплаты агентам»: агент запросил выплату в кабинете — у финансиста задача, здесь он её закрывает:
     * «Перевёл» (сумма, способ, фото чека), «Выдал наличными из кассы», «Зачёл из наличных агента»,
     * для аванса — «После окончания аренды»
     */
    function renderAgentPay() {
      const ap = st.ap;
      if (!ap || (!ap.open.length && !ap.recent.length)) return '';
      const cards = ap.open.map((r) => {
        const lines = r.lines.map((l) => (l.kind === 'accrued' ? `<li>${trRu('Начислено (закончившиеся аренды)')}: <b>${esc(baht(l.amount))}</b></li>`
          : l.kind === 'debt' ? `<li class="fin-less">${trRu('Минус долг агента')}: <b>${esc(baht(l.amount))}</b></li>`
            : `<li>${trRu('Аванс')}: ${esc(apWhat(l))} — ${trRu('аренда')} ${esc(baht(l.rent))}, ${trRu('клиент заплатил')} ${esc(baht(l.paid))}, ${trRu('комиссия')} ${esc(baht(l.commission))} → <b>${esc(baht(l.amount))}</b></li>`)).join('');
        const open = ap.canClose && st.apOpen === r.id;
        const f = st.apForm;
        const form = open ? `<form class="fin-agform" data-fin-ap="${r.id}" data-how="${st.apHow}" novalidate>
            ${st.apHow === 'transfer' ? `
              <label class="field"><span>${trRu('Сумма, ฿')}</span><input class="search" name="amount" inputmode="numeric" value="${esc(f.amount || String(r.amount))}"></label>
              <label class="field"><span>${trRu('Способ')}</span><select class="search" name="method">${[['transfer', trRu('Перевод')], ['card', trRu('Карта')]].map(([k, l]) => `<option value="${k}"${f.method === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
              <label class="field"><span>${trRu('Фото чека')}</span><input type="file" accept="image/*" data-fin-apphoto>${st.apPhoto ? `<span class="muted jr-small">✓ ${trRu('фото выбрано')}</span>` : ''}</label>`
              : st.apHow === 'till' ? `
              <label class="field"><span>${trRu('Сумма, ฿')}</span><input class="search" name="amount" inputmode="numeric" value="${esc(f.amount || String(r.amount))}"></label>
              <label class="field"><span>${trRu('Фото расписки (если есть)')}</span><input type="file" accept="image/*" data-fin-apphoto>${st.apPhoto ? `<span class="muted jr-small">✓ ${trRu('фото выбрано')}</span>` : ''}</label>
              <p class="muted jr-small">${trRu('Расход запишется на вас — наличными из кассы.')}</p>`
              : st.apHow === 'cash' ? `
              <label class="field"><span>${trRu('Сумма, ฿')}</span><input class="search" name="amount" inputmode="numeric" value="${esc(f.amount || String(Math.min(r.amount, r.cashThb)))}"></label>`
                : `<p class="muted jr-small">${trRu('Агент увидит «выплата после окончания аренды». В этот день запрос снова придёт вам задачей.')}</p>`}
            <label class="field"><span>${trRu('Заметка')}</span><input class="search" name="note" maxlength="300" value="${esc(f.note)}"></label>
            <div class="fin-agform__btns"><button type="submit" class="btn btn--primary btn--small"${st.apBusy ? ' disabled' : ''}>${trRu('Записать')}</button><button type="button" class="btn btn--small" data-fin-apcancel>${trRu('Отмена')}</button></div>
          </form>` : '';
        const buttons = ap.canClose && !open && r.state === 'open' ? `<div class="fin-ap__btns">
            <button type="button" class="btn btn--primary btn--small" data-fin-apopen="${r.id}" data-how="transfer">💸 ${trRu('Перевёл')}</button>
            <button type="button" class="btn btn--small" data-fin-apopen="${r.id}" data-how="till">💵 ${trRu('Выдал наличными из кассы')}</button>
            <button type="button" class="btn btn--small" data-fin-apopen="${r.id}" data-how="cash"${r.cashThb > 0 ? '' : ' disabled'}>🤝 ${trRu('Зачёл из наличных агента')}</button>
            ${r.canLater ? `<button type="button" class="btn btn--small" data-fin-apopen="${r.id}" data-how="later">⏳ ${trRu('После окончания аренды')}</button>` : ''}
          </div>` : '';
        return `<li class="fin-ap">
          <div class="fin-ap__head"><b>${esc(r.agent)}</b>${r.source && r.source !== r.agent ? ` <span class="muted">· ${esc(r.source)}</span>` : ''} — <b class="fin-more">${esc(baht(r.amount))}</b>
            <span class="muted jr-small">${esc(when(r.createdAt))}</span>
            ${r.state === 'wait' ? `<span class="pill">⏳ ${trRu('после')} ${esc(day(r.waitUntil))}</span>` : ''}</div>
          <ul class="fin-ap__lines">${lines}</ul>
          <p class="muted jr-small">${trRu('Наличных батов у агента')}: <b>${esc(baht(r.cashThb))}</b> · ${trRu('Куда переводить')}: ${r.payoutTo ? `<b>${esc(r.payoutTo)}</b>` : trRu('не указано — спросите агента')}${r.note ? ` · «${esc(r.note)}»` : ''}</p>
          ${buttons}${form}
        </li>`;
      }).join('');
      const recent = ap.recent.slice(0, 5).map((r) => `<li>${esc(when(r.doneAt || r.createdAt))} · ${esc(r.agent)} — <b>${esc(baht(r.state === 'done' ? r.doneAmount : r.amount))}</b>, ${esc(AP_HOW[r.state === 'cancelled' ? 'cancel' : r.doneHow] || '')}${r.doneBy ? ` <span class="muted">· ${esc(r.doneBy)}</span>` : ''}</li>`).join('');
      return section('agentpay', `🤝 ${trRu('Выплаты агентам')}${ap.open.length ? ` (${ap.open.length})` : ''}`,
        `${st.apMsg ? status(st.apMsg) : ''}${cards ? `<ul class="fin-ap__list">${cards}</ul>` : `<p class="muted">${trRu('Открытых запросов нет.')}</p>`}
        ${recent ? `<h4>${trRu('Закрытые за 30 дней')}</h4><ul class="fin-ap__recent">${recent}</ul>` : ''}`,
        trRu('Агент запрашивает выплату в своём кабинете: начисленное за закончившиеся аренды или аванс по брони, которая ещё идёт. Владельцу и админу приходит уведомление, финансисту — задача. Выплата запишется в кабинет агента и в расходы «Комиссия агентам».'));
    }

    async function photoData(file) {
      const src = await (window.createImageBitmap ? createImageBitmap(file) : new Promise((ok, fail) => {
        const img = new Image();
        img.onload = () => ok(img);
        img.onerror = fail;
        img.src = URL.createObjectURL(file);
      }));
      const w = src.width || src.naturalWidth;
      const h = src.height || src.naturalHeight;
      const scale = Math.min(1, 1600 / Math.max(w, h));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      const g = canvas.getContext('2d');
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(src, 0, 0, canvas.width, canvas.height);
      src.close?.();
      return canvas.toDataURL('image/jpeg', 0.85);
    }

    function saveAgentPay(form) {
      const e = form.elements;
      const how = form.dataset.how;
      const body = { id: Number(form.dataset.finAp), how, note: e.note?.value || '' };
      if (how !== 'later') body.amount = e.amount?.value || '';
      if (how === 'transfer') body.method = e.method?.value || 'transfer';
      if ((how === 'transfer' || how === 'till') && st.apPhoto) body.photo = st.apPhoto;
      st.apBusy = true;
      ctx.rerender();
      send('/agent/payout/close', JSON.stringify(body), 'application/json')
        .then(() => {
          st.apOpen = null; st.apHow = null; st.apPhoto = null; st.apForm = { amount: '', method: 'transfer', note: '' };
          st.apMsg = { kind: 'ok', text: how === 'later' ? trRu('Записано: аванс — после окончания аренды. Агенту придёт уведомление.') : trRu('Записано. Выплата — в кабинете агента и в расходах.') };
          loadAgentPay();
          loadPeriod();
        })
        .catch((err) => { st.apMsg = { kind: 'error', text: trRu(AP_ERR[err.code] || 'Не получилось. Попробуйте ещё раз.') }; })
        .finally(() => { st.apBusy = false; ctx.rerender(); });
    }

    const AG_ERR = {
      bad_amount: 'Введите сумму.', kept_above_commission: 'Оставить себе можно не больше комиссии к получению.',
      no_cabinet: 'У агента не выбран источник в «Доступах» — комиссию записать некуда.', unknown_agent: 'Агент не найден.'
    };

    function saveAgentCash(form) {
      const e = form.elements;
      const body = { staffId: Number(form.dataset.finAgcash), amount: e.amount.value, currency: e.currency.value, kept: e.kept.value, note: e.note.value };
      send('/agent/cash/handover', JSON.stringify(body), 'application/json')
        .then(() => { st.agOpen = null; st.agMsg = { kind: 'ok', text: trRu('Записано. Агенту придёт уведомление.') }; load(); })
        .catch((err) => { st.agMsg = { kind: 'error', text: trRu(AG_ERR[err.code] || 'Не получилось. Попробуйте ещё раз.') }; ctx.rerender(); });
    }

    /* ------------------------------------------------------- 3. Залоги */

    function renderDeposits(d) {
      const dp = d.deposits;
      const list = (st.withheldAll ? dp.withheldList : dp.withheldList.slice(0, 8)).map((w) => `
        <li><b>${esc(baht(w.withheld))}</b> · ${esc(day(w.ts))} · ${plates(w.plates)} · ${trRu('залог')} ${esc(num(w.deposit))}, ${trRu('вернули')} ${esc(num(w.returned))} · ${esc(w.author)}${journalLink(w.plates[0])}</li>`).join('');
      return section('dep', trRu('Залоги'), `
        <div class="stats fin-tiles">
          ${tile(trRu('На руках сейчас'), baht(dp.held), `${trRu('машин в аренде:')} ${dp.cars} — ${trRu('это долг клиентам')}`, 'held')}
          ${tile(trRu('Внесено'), baht(dp.taken), trRu('за период, по отчётам о выдаче'))}
          ${tile(trRu('Возвращено'), baht(dp.returned), trRu('за период, по отчётам о возврате'))}
          ${tile(trRu('Удержано'), baht(dp.withheld), `${trRu('возвратов с удержанием:')} ${dp.withheldCount}`)}
        </div>
        ${dp.withheldList.length ? `<h4>${trRu('Удержания из залога')}</h4><ul class="fin-list">${list}</ul>${showAll('withheldAll', dp.withheldList.length, 8)}` : ''}
        ${dp.noAmount ? `<p class="muted jr-small">${trRu('Ещё')} ${dp.noAmount} ${trRu('возврат(ов) без суммы возврата залога в отчёте — удержание по ним не посчитать.')}</p>` : ''}`,
      trRu('Удержано — залог (из отчёта о возврате или о выдаче) минус возвращённое клиенту: ремонт, топливо, штрафы.'));
    }

    /* ------------------------------------------------- 4. Долги клиентов */

    /** Что ответил бухгалтер на вопрос «клиент заплатил?» (группа, по-тайски) — строкой под долгом */
    function debtAsk(a) {
      if (!a) return '';
      const said = { paid: trRu('заплатил — внесите оплату, и долг закроется'), unpaid: trRu('не заплатил'), unknown: trRu('не знает'), other: trRu('ответ не распознан') }[a.answer];
      const text = said ? `${trRu('Бухгалтер')} ${day(a.at)}: ${said}${a.text ? ` · «${a.text}»` : ''}`
        : a.state === 'queued' ? trRu('Спросим бухгалтера в финансовой группе, заплатил ли клиент')
          : a.state === 'expired' ? trRu('Бухгалтер не ответил, заплатил ли клиент') : `${trRu('Спросили бухгалтера, заплатил ли клиент')} ${day(a.at)} · ${trRu('ждём ответа')}`;
      return `<div class="jr-small">💬 ${esc(text)}</div>`;
    }

    function renderDebts(d) {
      const debts = d.debts;
      const list = (st.debtsAll ? debts.list : debts.list.slice(0, 10)).map((x) => `
        <li><b>${esc(baht(x.amount))}</b> · ${plates(x.plates)} · ${esc(KIND[x.kind] || x.kind)} ${esc(day(x.ts))} · ${esc(x.author)}
          <div class="jr-small">${x.overdue ? `<b class="fin-less">${trRu('просрочено')} ${x.late} ${trRu('дн.')}</b> (${trRu('срок')} ${esc(day(x.due))})` : `${trRu('срок')} ${esc(day(x.due))}`}${x.note ? ` · «${esc(x.note)}»` : ''}${journalLink(x.plates[0])}</div>${debtAsk(x.ask)}</li>`).join('');
      return section('debt', trRu('Долги клиентов'), `
        <div class="stats fin-tiles stats--3">
          ${tile(trRu('Просрочено'), baht(debts.overdueSum), `${trRu('оплат:')} ${debts.overdueCount}`, debts.overdueSum ? 'held' : '')}
          ${tile(trRu('Ожидается'), baht(debts.upcomingSum), `${trRu('оплат:')} ${debts.upcomingCount}`)}
          ${tile(trRu('Всего должны'), baht(debts.overdueSum + debts.upcomingSum))}
        </div>
        ${debts.list.length ? `<ul class="fin-list">${list}</ul>${showAll('debtsAll', debts.list.length, 10)}` : ('<p class="muted">' + trRu('Долгов нет.') + '</p>')}`,
      trRu('На сегодня, за последние 90 дней: «Left amount» и «To collect» в выдаче, продлении и оплате, которые этот клиент ещё не доплатил. Оплата другого клиента за ту же машину его долг не закрывает.'));
    }

    /* ------------------------------------------------------- 5. Машины */

    function verdict(v, days) {
      if (v.sold) return `<span class="fin-badge">${trRu('продана')}${v.sold.soldOn ? ` ${esc(day(v.sold.soldOn))}` : ''}</span>`;
      if (!v.revenue && !v.rentedDays) return v.loan ? ('<span class="fin-badge fin-badge--bad">' + trRu('простаивает, кредит идёт') + '</span>') : ('<span class="fin-badge">' + trRu('простаивает') + '</span>');
      if (v.result < 0) return ('<span class="fin-badge fin-badge--bad">' + trRu('в минусе') + '</span>');
      if (days >= 28 && v.rentedDays && v.utilization < 25) return ('<span class="fin-badge fin-badge--warn">' + trRu('мало аренды') + '</span>');
      return ('<span class="fin-badge fin-badge--ok">' + trRu('окупается') + '</span>');
    }

    function renderLoans(d) {
      if (!ctx.can('access.admin')) return '';
      const list = d.loanList || [];
      const count = list.length || Object.keys(d.loans || {}).length;
      // Остаток долга уменьшают расходы статьи «🏦 Кредит» по этой машине
      const table = list.length ? `<table class="fin-table fin-loans__list"><thead><tr><th>${trRu('Машина')}</th><th>${trRu('В месяц')}</th><th>${trRu('Остаток долга')}</th><th>${trRu('Заплачено в этом месяце')}</th></tr></thead><tbody>
        ${list.map((l) => `<tr><td><span class="plate">#${esc(l.plate)}</span></td><td class="fin-num" data-label="${trRu('В месяц')}">${esc(l.monthly ? num(l.monthly) : '—')}</td>
          <td class="fin-num" data-label="${trRu('Остаток долга')}">${l.remaining !== null && l.remaining !== undefined ? `<b>${esc(num(l.remaining))}</b>` : `<span class="muted jr-small">${trRu('не указан')}</span>`}</td>
          <td class="fin-num" data-label="${trRu('Заплачено в этом месяце')}">${esc(l.paidMonth ? num(l.paidMonth) : '—')}</td></tr>`).join('')}</tbody></table>` : '';
      if (!st.loansOpen) return `${table}<button type="button" class="btn btn--small" data-fin-loans-open>💳 ${trRu('Кредиты по машинам')}${count ? ` (${count})` : ''}</button>${status(st.loansMsg)}`;
      const text = list.length
        ? list.map((l) => [l.plate, l.monthly || 0, ...(l.remaining !== null && l.remaining !== undefined ? [l.remaining] : [])].join(' — ')).join('\n')
        : Object.entries(d.loans || {}).map(([plate, sum]) => `${plate} — ${sum}`).join('\n');
      return `
        <form class="fin-loans" data-fin-loans>
          <label class="field"><span>${trRu('По строке на машину: госномер — платёж в месяц — остаток долга (в батах). Каждый расход «🏦 Кредит» по машине уменьшает остаток.')}</span>
            <textarea name="loans" class="search" rows="6" placeholder="5257 — 12 000 — 350 000&#10;7836 — 9 500 — 120 000">${esc(text)}</textarea></label>
          <div class="ac-form__buttons"><button type="submit" class="btn btn--primary btn--small">${trRu('Сохранить')}</button>
            <button type="button" class="btn btn--small" data-fin-loans-cancel>${trRu('Отмена')}</button></div>
        </form>${status(st.loansMsg)}`;
    }

    function renderVehicles(d) {
      const list = [...d.vehicles].sort((a, b) => {
        if (st.sort === 'util') return b.utilization - a.utilization || b.revenue - a.revenue;
        if (st.sort === 'result') return a.result - b.result;
        return b.revenue - a.revenue || b.rentedDays - a.rentedDays;
      });
      const idle = list.filter((v) => !v.sold && !v.revenue && !v.rentedDays).length;
      const rows = list.map((v) => `
        <tr${v.revenue || v.rentedDays ? '' : ' class="fin-idle"'}>
          <td><b>${esc(v.model || '—')}</b> <span class="plate">#${esc(v.plate)}</span><div>${verdict(v, d.period.days)}</div></td>
          <td class="fin-num" data-label="${trRu('Выручка')}">${esc(v.revenue ? num(v.revenue) : '—')}</td>
          <td data-label="${trRu('Загрузка')}">${v.rentedDays || !v.revenue ? `<span><span class="fin-bar" title="${v.utilization}%"><span style="width:${v.utilization}%"></span></span><span class="jr-small">${v.utilization}% · ${v.rentedDays} ${trRu('дн.')}</span></span>` : ('<span class="muted jr-small">' + trRu('нет дат в отчётах') + '</span>')}</td>
          <td class="fin-num" data-label="${trRu('Ремонт')}">${esc(v.repair ? num(v.repair) : '—')}</td>
          <td class="fin-num" data-label="${trRu('Прочие расходы')}">${esc(v.otherCosts ? num(v.otherCosts) : '—')}</td>
          <td class="fin-num" data-label="${trRu('Кредит')}">${esc(v.loan ? num(v.loan) : '—')}</td>
          <td class="fin-num" data-label="${trRu('Итог')}"><b class="${v.result < 0 ? 'fin-less' : ''}">${esc(num(v.result))}</b></td>
        </tr>`).join('');
      return section('cars', trRu('Машины: окупаемость'), `
        <div class="chips fin-sort">
          <button type="button" class="chip" data-fin-sort="revenue" aria-pressed="${st.sort === 'revenue'}">${trRu('По выручке')}</button>
          <button type="button" class="chip" data-fin-sort="util" aria-pressed="${st.sort === 'util'}">${trRu('По загрузке')}</button>
          <button type="button" class="chip" data-fin-sort="result" aria-pressed="${st.sort === 'result'}">${trRu('Сначала убыточные')}</button>
        </div>
        <p class="muted jr-small">${trRu('Итог = выручка − ремонт − прочие расходы по машине − кредит за период. Простаивали:')} ${idle}. ${trRu('Чтобы решать «продавать или нет», смотрите «90 дней» или «С начала года».')}</p>
        <div class="table-wrap"><table class="fin-table fin-table--wide fin-table--stack">
          <thead><tr><th>${trRu('Машина')}</th><th class="fin-num">${trRu('Выручка')}</th><th>${trRu('Загрузка')}</th><th class="fin-num">${trRu('Ремонт')}</th><th class="fin-num">${trRu('Прочие расходы')}</th><th class="fin-num">${trRu('Кредит')}</th><th class="fin-num">${trRu('Итог')}</th></tr></thead>
          <tbody>${rows}</tbody></table></div>
        ${renderLoans(d)}`,
      trRu('Выручка и дни аренды — из отчётов группы; ремонт, топливо, мойка, страховка, налог — из кассы WS (колонка «Автомобиль») и сообщений «Expense: … #госномер»; кредит вводит админ.'));
    }

    function renderSoldVehicles(d) {
      const list = d.soldVehicles || [];
      if (!list.length) return '';
      const rows = list.map((v) => `
        <tr>
          <td><b>${esc(v.model || '—')}</b> <span class="plate">#${esc(v.plate)}</span>
            <div class="muted jr-small">${trRu('продана')} ${esc(v.soldOn ? day(v.soldOn) : trRu('— дата не указана'))}${v.first ? ` · ${trRu('в отчётах с')} ${esc(day(v.first))} ${trRu('по')} ${esc(day(v.last))}` : ''}</div></td>
          <td class="fin-num" data-label="${trRu('Выручка')}">${esc(v.revenue ? num(v.revenue) : '—')}</td>
          <td class="fin-num" data-label="${trRu('Покупка')}">${esc(v.purchase ? num(v.purchase) : '—')}</td>
          <td class="fin-num" data-label="${trRu('Ремонт')}">${esc(v.repair ? num(v.repair) : '—')}</td>
          <td class="fin-num" data-label="${trRu('Прочие расходы')}">${esc(v.other ? num(v.other) : '—')}</td>
          <td class="fin-num" data-label="${trRu('Цена продажи')}">${v.price ? esc(num(v.price)) : ('<span class="muted">' + trRu('не указана') + '</span>')}</td>
          <td class="fin-num" data-label="${trRu('Итог')}"><b class="${v.result < 0 ? 'fin-less' : ''}">${esc(num(v.result))}</b></td>
        </tr>`).join('');
      return section('sold', trRu('Проданные машины — за всё время'), `
        <div class="table-wrap"><table class="fin-table fin-table--wide fin-table--stack">
          <thead><tr><th>${trRu('Машина')}</th><th class="fin-num">${trRu('Выручка')}</th><th class="fin-num">${trRu('Покупка')}</th><th class="fin-num">${trRu('Ремонт')}</th><th class="fin-num">${trRu('Прочие расходы')}</th><th class="fin-num">${trRu('Цена продажи')}</th><th class="fin-num">${trRu('Итог')}</th></tr></thead>
          <tbody>${rows}</tbody></table></div>
        <p class="muted jr-small">${trRu('Итог = выручка − покупка − ремонт − прочие расходы + цена продажи. Покупка и расходы — по кассе WS (с')} ${esc(d.cashbook ? day(d.cashbook.coveredFrom) : '—')}): ${trRu('если машину купили раньше, покупки здесь нет. Дату и цену продажи админ вносит во вкладке «Парк» → «Проданные машины».')}</p>`,
      trRu('Отмечены «Продана» во вкладке «Парк». В парк, календарь, сайт и простой они больше не входят.'));
    }

    /* ------------------------------------------------------ 6. Расходы */

    function renderSalary(e) {
      const sal = e.salary;
      if (!sal.ratesSet) return ('<p class="muted jr-small">' + trRu('Зарплата по табелю появится, когда в «Доступах» у сотрудников будет заполнена «Ставка в час».') + '</p>');
      const people = sal.people.map((p) => `<tr><td>${esc(p.name)}</td><td class="fin-num">${esc(String(p.hours))} ${trRu('ч')}</td><td class="fin-num">${esc(num(p.rate))}</td><td class="fin-num"><b>${esc(num(p.sum))}</b></td></tr>`).join('');
      const paid = e.categories.find((c) => c.key === 'salary');
      return `<h4>${trRu('Зарплата по табелю: часы × ставка')}</h4>
        ${sal.people.length ? `<div class="table-wrap"><table class="fin-table"><thead><tr><th>${trRu('Сотрудник')}</th><th class="fin-num">${trRu('Часы')}</th><th class="fin-num">${trRu('Ставка, ฿/ч')}</th><th class="fin-num">${trRu('Начислено')}</th></tr></thead><tbody>${people}</tbody></table></div>` : ''}
        <p class="muted jr-small">${trRu('Начислено по табелю:')} <b>${esc(baht(sal.total))}</b>${paid ? `; ${trRu('выплачено по кассе')} WS (Salary): ${esc(baht(paid.sum))}` : ''}. ${trRu('Табель — по отметкам «Morning» и «Good night» в группе; ставки — во вкладке «Доступы».')}</p>`;
    }

    function renderExpenses(d) {
      const e = d.expenses;
      let sources = '';
      if (e.cashTo) sources = `${trRu('касса')} WS ${day(e.cashFrom)} — ${dayEnd(e.cashTo)}${e.groupReports ? ` ${trRu('и сообщения «Expense:» вне кассы')} (${e.groupReports})` : ''}`;
      else if (e.groupReports) sources = `${trRu('сообщения «Expense:» в группе')} (${e.groupReports})`;
      const rows = e.categories.map((c) => {
        let src = '';
        const portalWhat = c.key === 'it' ? trRu('«Настройки»') : trRu('портал (чеки)');
        if (c.portal && (c.ws || c.group)) src = `<div class="muted jr-small">${portalWhat} ${esc(num(c.portal))} · ${trRu('касса и группа')} ${esc(num(c.ws + c.group))}</div>`;
        else if (c.portal) src = `<div class="muted jr-small">${c.key === 'it' ? trRu('оплаты сервисов из «Настроек»') : trRu('чеки из «＋ Операция»')}</div>`;
        else if (c.ws && c.group) src = `<div class="muted jr-small">${trRu('касса')} ${esc(num(c.ws))} · ${trRu('группа')} ${esc(num(c.group))}</div>`;
        else if (c.group) src = ('<div class="muted jr-small">' + trRu('из группы') + '</div>');
        return `<tr><td><b>${esc(trRu(c.label))}</b>${src}</td><td class="fin-num">${esc(baht(c.sum))}</td><td class="fin-num muted">${esc(num(c.count))}</td></tr>`;
      }).join('');
      const ads = e.categories.some((c) => c.key === 'ads') ? '' : ('<p class="muted jr-small">' + trRu('Рекламы в расходах нет — в кассе WS такой статьи нет. Пишите её в группу:') + ' «Expense: 2,000 THB Facebook ads».</p>');
      const empty = d.cashbook ? trRu('За этот период расходов нет ни в кассе WS, ни в группе.') : trRu('Расходов пока нет: загрузите кассу WS (блок «Сверка») или пишите расходы в группу.');
      const table = e.categories.length ? `
        <div class="table-wrap"><table class="fin-table"><thead><tr><th>${trRu('Статья')}</th><th class="fin-num">${trRu('Сумма')}</th><th class="fin-num">${trRu('Записей')}</th></tr></thead>
          <tbody>${rows}</tbody><tfoot><tr><td><b>${trRu('Итого расходов')}</b></td><td class="fin-num"><b>${esc(baht(e.total))}</b></td><td></td></tr></tfoot></table></div>
        ${e.notOperating.length ? `<p class="muted jr-small">${trRu('Не входят в расходы:')} ${e.notOperating.map((c) => `${esc(trRu(c.label))} — ${esc(baht(c.sum))}`).join(', ')}.</p>` : ''}
        ${ads}` : `<p class="muted">${empty}</p>`;
      const ws = e.ws ? `<p class="muted jr-small">${trRu('По кассе WS: приход без залогов')} ${esc(baht(e.ws.income))}, ${trRu('залоги внесено')} ${esc(baht(e.ws.depositsIn))} / ${trRu('возвращено')} ${esc(baht(e.ws.depositsOut))}. ${trRu('Перемещения денег (снятие и внесение средств) — не расход.')}</p>` : '';
      return section('exp', trRu('Расходы по статьям'), `${table}${ws}${renderReceipts()}${renderSalary(e)}
        <p class="muted jr-small">${trRu('Чтобы со временем отказаться от WS, расходы можно писать в группу одной строкой — статья определится по словам')} (fuel, repair, wash, taxi, salary, overtime, ads, office, insurance, tax):</p>
        ${template('expense')}`, sources ? `${trRu('Источник:')} ${esc(sources.replace(/\.$/, ''))}.` : '');
    }

    /** Расходы по чекам из «＋ Операция»: кто, за что, фото чека; ошибочный — удалить */
    function renderReceipts() {
      const r = st.receipts;
      if (!r || !r.items.length) return '';
      const list = st.receiptsAll ? r.items : r.items.slice(0, 15);
      const pay = { cash: trRu('наличные'), transfer: trRu('перевод'), card: trRu('карта') };
      return `<h4>${trRu('Чеки из «＋ Операция»')}</h4><div class="table-wrap"><table class="fin-table fin-table--wide fin-table--stack">
        <thead><tr><th>${trRu('Дата')}</th><th>${trRu('Статья')}</th><th>${trRu('Что')}</th><th class="fin-num">${trRu('Сумма')}</th><th>${trRu('Кто')}</th><th></th></tr></thead>
        <tbody>${list.map((x) => `<tr>
          <td data-label="${trRu('Дата')}">${esc(day(x.date))}</td>
          <td data-label="${trRu('Статья')}">${esc(x.label)}${x.plate ? ` <span class="plate">#${esc(x.plate)}</span>` : ''}</td>
          <td data-label="${trRu('Что')}">${esc([x.vendor, x.note].filter(Boolean).join(' — ') || '—')}</td>
          <td class="fin-num" data-label="${trRu('Сумма')}"><b>${esc(baht(x.thb))}</b>${x.currency !== 'THB' ? `<div class="muted jr-small">${esc(num(x.amount))} ${esc(x.currency)}</div>` : ''}${x.method ? `<div class="muted jr-small">${esc(pay[x.method] || x.method)}</div>` : ''}</td>
          <td data-label="${trRu('Кто')}">${esc(x.by || '—')}</td>
          <td>${x.receipt ? `<a class="link jr-small" href="/api/staff/expenses/photo?id=${x.id}" target="_blank" rel="noopener">🧾 ${trRu('чек')}</a>` : ''}
            ${r.canDelete ? ` <button type="button" class="link jr-small fin-less" data-fin-expdel="${x.id}">${trRu('удалить')}</button>` : ''}</td>
        </tr>`).join('')}</tbody></table></div>${showAll('receiptsAll', r.items.length, 15)}`;
    }

    /* ------------------------------------------------------ 7. Прогноз */

    function renderForecast(d) {
      const f = d.forecast;
      return section('fc', trRu('Прогноз: брони на 30 дней вперёд'), `
        <div class="stats fin-tiles">
          ${tile(trRu('Броней'), num(f.bookings))}
          ${tile(trRu('Ожидается выручки'), baht(f.total))}
          ${tile(trRu('Уже предоплачено'), baht(f.prepaid))}
          ${tile(trRu('Осталось получить'), baht(f.left), '', 'in')}
        </div>`, trRu('По броням в группе с датой начала аренды в ближайшие 30 дней.'));
    }

    /* ------------------------------------------------- 8. Сверка с WS */

    function renderWsCheck(d) {
      const meta = d.cashbook;
      const uploadBox = ctx.can('access.admin') ? `
        <label class="btn btn--small"><span>📄 ${meta ? trRu('Загрузить новую кассу (.xlsx)') : trRu('Загрузить кассу из WS (.xlsx)')}</span><input type="file" accept=".xlsx" data-fin-cashbook hidden></label>
        ${status(st.upload)}` : '';
      const intro = meta
        ? `${trRu('Касса загружена:')} ${esc(day(meta.coveredFrom))} — ${esc(day(meta.coveredTo))} (${trRu('последняя загрузка')} ${esc(when(meta.at))}). ${trRu('Сверяем там, где есть и касса, и отчёты группы.')}`
        : trRu('Загрузите выгрузку «Касса» из WS (Отчёты → Касса → Excel). Портал сравнит её с отчётами группы и покажет расхождения. Повторная загрузка заменяет данные за тот же период. Всю кассу видит Аналитик, а расчёты с 3 декабря идут по порталу и группе.');
      const title = trRu('Сверка: группа и касса WS');
      const w = d.wsCheck;
      if (!meta) return section('ws', title, uploadBox, intro);
      if (!w) return section('ws', title, `${uploadBox}<p class="muted">${trRu('За выбранный период нет одновременно и кассы, и отчётов группы (отчёты есть с')} ${esc(day(d.dataFrom))}).</p>`, intro);
      const cats = w.categories.map((c) => `<tr><td><b>${esc(trRu(c.label))}</b></td><td class="fin-num">${esc(num(c.ws))}</td><td class="fin-num">${esc(num(c.group))}</td>${diffCell(c.ws, c.group)}</tr>`).join('');
      const months = w.months.length > 1 ? `
        <h4>${trRu('По месяцам: аренда, доп. услуги и предоплата')}</h4>
        <div class="table-wrap"><table class="fin-table"><thead><tr><th>${trRu('Месяц')}</th><th class="fin-num">${trRu('Касса')} WS</th><th class="fin-num">${trRu('Группа')}</th><th class="fin-num">${trRu('Разница')}</th></tr></thead>
        <tbody>${w.months.map((m) => {
          const ws = m.ws.rent + m.ws.extras + m.ws.prepaid;
          const gr = m.group.rent + m.group.extras + m.group.prepaid;
          return `<tr><td>${esc(monthName(m.month))}</td><td class="fin-num">${esc(num(ws))}</td><td class="fin-num">${esc(num(gr))}</td>${diffCell(ws, gr)}</tr>`;
        }).join('')}</tbody></table></div>` : '';
      const vehicles = w.vehicles.length ? `
        <h4>${trRu('Машины с самой большой разницей')}</h4>
        <div class="table-wrap"><table class="fin-table"><thead><tr><th>${trRu('Машина')}</th><th class="fin-num">${trRu('Касса')} WS</th><th class="fin-num">${trRu('Группа')}</th><th class="fin-num">${trRu('Разница')}</th></tr></thead>
        <tbody>${w.vehicles.map((v) => `<tr><td>${esc(v.vehicle || '—')} <span class="plate">#${esc(v.plate)}</span></td><td class="fin-num">${esc(num(v.ws))}</td><td class="fin-num">${esc(num(v.group))}</td>${diffCell(v.ws, v.group)}</tr>`).join('')}</tbody></table></div>` : '';
      const wsOnlyList = (st.wsOnlyAll ? w.wsOnly : w.wsOnly.slice(0, 10)).map((x) => `
        <li><b>${esc(baht(x.sum))}</b> · ${esc(day(x.ts))} · ${esc(x.vehicle || `#${x.plate}`)}${x.booking ? ` · ${trRu('бронь')} WS № ${esc(x.booking)}` : ''}${x.client ? ` · ${esc(x.client)}` : ''}${journalLink(x.plate, trRu('журнал по машине'))}</li>`).join('');
      const groupOnlyList = (st.groupOnlyAll ? w.groupOnly : w.groupOnly.slice(0, 10)).map((x) => `
        <li><b>${esc(baht(x.sum))}</b> · ${esc(day(x.ts))} · ${esc(KIND[x.kind] || x.kind)} · ${plates(x.plates)} · ${esc(x.author)}${journalLink(x.plates[0])}</li>`).join('');
      return section('ws', title, `${uploadBox}
        <p class="muted jr-small">${trRu('Окно сверки:')} ${esc(day(w.from))} — ${esc(dayEnd(w.to))}. «+» — ${trRu('в кассе больше, чем в отчётах группы; «−» — меньше.')}</p>
        <div class="table-wrap"><table class="fin-table"><thead><tr><th>${trRu('Статья')}</th><th class="fin-num">${trRu('Касса')} WS</th><th class="fin-num">${trRu('Группа')}</th><th class="fin-num">${trRu('Разница')}</th></tr></thead><tbody>${cats}</tbody></table></div>
        ${months}
        ${vehicles}
        <h4>${trRu('В кассе WS есть, в группе нет отчёта:')} ${esc(num(w.wsOnlyCount))} ${trRu('на')} ${esc(baht(w.wsOnlySum))}</h4>
        <p class="muted jr-small">${trRu('Оплата в кассе по броне, а в группе по этой машине нет отчёта ±3 дня — отчёт не написали или в нём нет госномера.')}</p>
        ${w.wsOnly.length ? `<ul class="fin-list">${wsOnlyList}</ul>${showAll('wsOnlyAll', w.wsOnly.length, 10)}` : ('<p class="muted">' + trRu('Нет.') + '</p>')}
        <h4>${trRu('В группе есть, в кассе WS нет:')} ${esc(num(w.groupOnlyCount))} ${trRu('на')} ${esc(baht(w.groupOnlySum))}</h4>
        <p class="muted jr-small">${trRu('Отчёт с деньгами в группе, а в кассе по этой машине ±3 дня ничего нет — деньги не внесли в')} WS.</p>
        ${w.groupOnly.length ? `<ul class="fin-list">${groupOnlyList}</ul>${showAll('groupOnlyAll', w.groupOnly.length, 10)}` : ('<p class="muted">' + trRu('Нет.') + '</p>')}
        <p class="muted jr-small">${trRu('Наличные — сверка «группа ↔ касса офиса» в блоке «Касса».')}</p>`, intro);
    }

    /* -------------------------------------------- ИИ-касса: сообщения группы про деньги (тест) */

    const AI_ACC = { op: trRu('операционный сейф'), dep: trRu('залоговый сейф') };
    const aiAccount = (k) => (String(k).startsWith('staff:') ? String(k).slice(6) : AI_ACC[k] || k);
    const AI_METHOD = { cash: trRu('наличные'), transfer: trRu('перевод'), card: trRu('карта') };
    function aiLine(l) {
      if (l.balance) return `<li>📌 ${trRu('остаток')} — ${esc(trRu(l.account || ''))}: <b>${esc(baht(l.thb))}</b></li>`;
      const extra = [l.purpose && trRu(l.purpose), AI_METHOD[l.method] || '', l.note].filter(Boolean).join(' · ');
      return `<li>${esc(trRu(l.from || '?'))} → ${esc(trRu(l.to || '?'))}: <b>${esc(baht(l.thb))}</b>${extra ? ` <span class="muted">${esc(extra)}</span>` : ''}</li>`;
    }
    function renderAi() {
      const a = st.ai;
      if (!a) return '';
      const b = a.balances;
      const c = (k) => a.counts[k]?.n || 0;
      const usd = Object.values(a.counts).reduce((s, x) => s + (x.usd || 0), 0);
      const blocked = a.blocked === 'ai_no_key' ? trRu('ИИ выключен: нет ключа ANTHROPIC_API_KEY — сообщения ждут в очереди.')
        : a.blocked === 'ai_no_credit' ? trRu('На счёте Anthropic кончились деньги — сообщения ждут в очереди и разберутся сами после пополнения (console.anthropic.com → Billing).')
        : a.blocked === 'ai_limit' ? trRu('Месячный лимит ИИ исчерпан — сообщения ждут в очереди. Поднять лимит: «Настройки» → «🤖 ИИ-боты».')
        : a.blocked === 'ai_bot_off' ? trRu('Бот ④ «Счетовод» выключен — сообщения ждут в очереди. Включить: «🪪 Персонал» → «Счетовод».')
        : a.blocked === 'ai_bot_budget' ? trRu('Бюджет бота ④ «Счетовод» на месяц исчерпан — сообщения ждут в очереди. Поднять: «🪪 Персонал» → «Счетовод».')
        : a.blocked === 'ai_task_off' ? trRu('Чтение группы закрыто роли «💰 ИИ: Счетовод» — сообщения ждут в очереди. Открыть: «Доступы».') : '';
      const t = b.totals || { op: b.op, dep: b.dep };
      const tiles = `<div class="stats fin-tiles">
        ${tile(trRu('Операционные — всего'), baht(t.op), `${trRu('в сейфе офиса')} ${baht(b.op)}, ${trRu('у сотрудников')} ${baht(t.op - b.op)}`)}
        ${tile(trRu('Залоги — всего'), baht(t.dep), `${trRu('в залоговом сейфе')} ${baht(b.dep)}, ${trRu('у сотрудников')} ${baht(t.dep - b.dep)}`)}
      </div>`;
      const cell = (n) => `<td class="fin-num ${n < 0 ? 'fin-less' : ''}">${esc(baht(n))}</td>`;
      const people = b.staff.length ? `<div class="table-wrap"><table class="fin-table"><thead><tr><th>${trRu('Сотрудник')}</th><th class="fin-num">${trRu('Операционные')}</th><th class="fin-num">${trRu('Залоги')}</th><th class="fin-num">${trRu('Всего на руках')}</th><th>${trRu('Последнее движение')}</th></tr></thead>
        <tbody>${b.staff.map((s) => `<tr><td>${esc(s.name)}</td>${cell(s.op ?? s.thb)}${cell(s.dep ?? 0)}${cell(s.thb)}<td>${esc(when(s.last))}</td></tr>`).join('')}</tbody></table></div>`
        : ('<p class="muted">' + trRu('Пока ни у кого.') + '</p>');
      const checks = b.checks.length ? `<h4>${trRu('Сверка с «закрытием дня»')}</h4><ul class="fin-list">${b.checks.map((x) => `<li>${esc(when(x.at))} · ${esc(aiAccount(x.account))}: ${trRu('посчитано')} ${esc(baht(x.counted))}, ${trRu('в сообщении')} ${esc(baht(x.reported))} — <b class="${Math.abs(x.diff) >= 1 ? 'fin-less' : 'fin-ok'}">${esc(signed(x.diff))} ฿</b></li>`).join('')}</ul>` : '';
      const STATUS = { queued: trRu('⏳ в очереди'), error: trRu('⚠ ИИ не смог разобрать'), ignored: trRu('🚫 не учитывается') };
      // Счетовод читает каждое сообщение группы — «не про деньги» по умолчанию свёрнуты.
      const noMoney = (e) => e.status === 'done' && e.relevant === false;
      const hidden = a.entries.filter(noMoney).length;
      const shown = st.aiNoMoney ? a.entries : a.entries.filter((e) => !noMoney(e));
      const list = st.aiAll ? shown : shown.slice(0, 30);
      const items = list.map((e) => {
        const pills = [STATUS[e.status] ? `<span class="pill">${esc(STATUS[e.status])}</span>` : '', noMoney(e) ? ('<span class="pill">' + trRu('не про деньги') + '</span>') : '',
          e.photos ? `<span class="pill">📷 ${esc(e.photos)}</span>` : '',
          e.skip ? `<span class="pill">${e.skip === 'plan' ? trRu('план — деньги ещё не получены') : trRu('повтор отчёта')}</span>` : '',
          e.unsure ? ('<span class="pill">❓ ' + trRu('неуверенно') + '</span>') : ''].join(' ');
        const btns = !a.canEdit ? '' : [
          e.status === 'done' && e.relevant ? `<button type="button" class="btn btn--small" data-fin-aiignore="${esc(e.id)}:1">${trRu('Неверно — не учитывать')}</button>` : '',
          e.status === 'ignored' ? `<button type="button" class="btn btn--small" data-fin-aiignore="${esc(e.id)}:0">${trRu('Учитывать снова')}</button>` : '',
          e.status !== 'queued' ? `<button type="button" class="btn btn--small" data-fin-airetry="${esc(e.id)}">${trRu('Распознать заново')}</button>` : ''
        ].join(' ');
        return `<li class="${e.status === 'ignored' || (e.status === 'done' && e.relevant === false) ? 'fin-ai--off' : ''}">
          <div><span class="muted">${esc(when(e.at))} · ${esc(e.who || '—')}</span> ${pills}</div>
          ${e.summary ? `<div><b>${esc(e.summary)}</b></div>` : ''}
          ${e.lines.length ? `<ul class="fin-ai-moves">${e.lines.map(aiLine).join('')}</ul>` : ''}
          ${e.question ? `<div class="muted jr-small">❓ ${esc(e.question)}</div>` : ''}
          <details class="fin-ai-src"><summary>${trRu('Сообщение в группе')}</summary><pre class="fin-template">${esc(e.text)}</pre></details>
          ${btns ? `<div class="fin-disc-btns">${btns}</div>` : ''}
        </li>`;
      }).join('');
      const portalItems = (st.aiPortalAll ? a.portal : a.portal.slice(0, 10)).map((l) => `<li><span class="muted">${esc(when(l.at))}</span> ${aiLine(l).replace(/^<li>|<\/li>$/g, '')}</li>`).join('');
      const intro = trRu('Счетовод ④ читает каждое сообщение рабочей группы, отчёты о выдаче и возврате и фото чеков и переводов с суммой в подписи — и записывает деньги как движение «откуда → куда»: сдачу кассы, закрытие дня, расходы, залоги, оплаты, выплаты. ')
        + trRu('Деньги из «＋ Операция» добавляются как есть. Из этого считаются остатки сейфов и наличные у сотрудников — отдельно операционные и залоги (у сотрудника в кармане может быть и то, и другое). «Всего» — сейф офиса плюс деньги на руках. Это тест: в общие цифры «Финансов» пока не входит — копим данные несколько дней.');
      // Бухгалтер ведёт отчёт в портале: касса — её отчёт, у сотрудников — только то, что она ещё не внесла
      const introNow = trRu('Счетовод ④ читает сообщения рабочей группы и записывает деньги как движение «откуда → куда». Остатки считаются иначе: касса офиса — из отчёта бухгалтера, у сотрудников — наличные, которые они приняли по отчётам, а бухгалтер ещё не внесла.');
      return section('ai', trRu('ИИ-касса — сообщения группы про деньги (тест)'), `
        ${blocked ? `<p class="md-status is-error" role="status">${esc(blocked)}</p>` : ''}
        ${tiles}
        <h4>${b.items ? trRu('Наличные: не сдано') : trRu('Наличные у сотрудников')}</h4>${b.items && window.CashHand ? window.CashHand.render(b.items, { esc, tr: trRu, money: baht, since: b.sinceDay }) : people}
        ${checks}
        <h4>${trRu('Журнал за период')}</h4>
        <p class="muted jr-small">${trRu('Разобрано')} ${c('done')} · ${trRu('в очереди')} ${c('queued')}${c('error') ? ` · ${trRu('не разобрано')} ${c('error')}` : ''} · ${trRu('не учитывается')} ${c('ignored')} · ${trRu('расход на ИИ')} ${usd.toFixed(2)} $ — ${trRu('с')} ${esc(when(a.since))}</p>
        <ul class="fin-ops">${items || ('<li class="muted">' + trRu('За период сообщений про деньги нет.') + '</li>')}</ul>${showAll('aiAll', shown.length, 30)}
        ${hidden && !st.aiNoMoney ? `<button type="button" class="btn btn--small" data-fin-all="aiNoMoney">${trRu('Показать и сообщения не про деньги')} (${hidden})</button>` : ''}
        ${a.portal.length ? `<h4>${trRu('Из «＋ Операция» (без ИИ)')}</h4><ul class="fin-ops">${portalItems}</ul>${showAll('aiPortalAll', a.portal.length, 10)}` : ''}`, b.items ? introNow : intro);
    }

    /* ------------------------------------------- Сейчас: кассы и прибыль */

    function renderNow() {
      const f = st.now;
      if (!f) return '';
      const ai = f.source === 'ai';
      const p = f.profit || {};
      const today = p.today || {};
      const month = p.total || {};
      const monthLabel = p.month ? monthName(p.month) : trRu('этот месяц');
      // Доля инвесторов (владелец и админ): расходы инвестора больше его доли — «+»
      const invPart = (x) => (x.investors ? ` ${x.investors > 0 ? '−' : '+'} ${trRu('доля инвесторов')} ${baht(Math.abs(x.investors))}` : '');
      // Владелец и админ: вместо двух касс — итоги баланса коротко (как 4-е сообщение в Telegram в 19:30)
      const s = f.short;
      const usd = (n) => (s?.usd ? `${num(n / s.usd)} $` : baht(n));
      const cash = s ? `
        <button type="button" class="stat fin-tile fin-tile--link${s.free < 0 ? ' fin-tile--bad' : ''}" data-fin-go="balance">
          <div class="stat__label">${trRu('💼 Свободные деньги')}</div><div class="stat__value">${esc(baht(s.free))}</div>
          <div class="muted jr-small">${s.usd ? `${esc(usd(s.free))} · ` : ''}${trRu('деньги')} ${esc(baht(s.money))} · ${trRu('дебиторка')} ${esc(baht(s.recv))}${s.old ? ` (⚠ >30 ${trRu('дн')}: ${esc(baht(s.old))})` : ''}</div></button>
        <button type="button" class="stat fin-tile fin-tile--link${s.equity < 0 ? ' fin-tile--bad' : ''}" data-fin-go="balance">
          <div class="stat__label">${trRu('🏛 Собственный капитал')}</div><div class="stat__value">${esc(baht(s.equity))}</div>
          <div class="muted jr-small">${s.usd ? `${esc(usd(s.equity))} · ` : ''}${trRu('пассивы')} ${esc(baht(s.liab))} · ${trRu('техника')} ${esc(baht(s.vehicles))}${s.usd ? ` · 1 $ = ${esc(String(Math.round(s.usd * 100) / 100))} ฿` : ''}</div></button>`
        : `${tile(trRu('💰 Операционная касса'), baht(f.cashToday), ai ? `${trRu('в сейфе офиса')} ${baht(f.office?.op)}, ${trRu('на руках у сотрудников')} ${baht(f.onHand?.op)}` : trRu('наличный приход за сегодня (ИИ-касса ещё не заполнена)'))}
        ${tile(trRu('🔒 Залоговая касса'), baht(f.depositsHeld), ai ? `${trRu('в залоговом сейфе')} ${baht(f.office?.dep)}, ${trRu('на руках')} ${baht(f.onHand?.dep)}` : trRu('залоги на руках по отчётам группы'))}`;
      return `<div class="stats fin-tiles fin-now">
        ${cash}
        ${tile(trRu('📈 Прибыль сегодня'), `${today.profit >= 0 ? '+' : ''}${baht(today.profit)}`, `${trRu('выручка')} ${baht(today.revenue)} − ${trRu('расходы')} ${baht(today.expenses)}${invPart(today)}${today.expensesKnown ? '' : trRu(' (расходов за день нет)')}`, today.profit < 0 ? 'bad' : '')}
        ${tile(`📅 ${trRu('Прибыль:')} ${monthLabel}`, `${month.profit >= 0 ? '+' : ''}${baht(month.profit)}`, `${trRu('выручка')} ${baht(month.revenue)} − ${trRu('расходы')} ${baht(month.expenses)}${invPart(month)}${f.audit && !f.audit.done ? trRu(' · ⚠ не сверено') : ''}`, month.profit < 0 ? 'bad' : '')}
      </div>`;
    }

    /* ------------------------------------- Валюта в кассе (последний отчёт бухгалтера) */

    const fmtRate = new Intl.NumberFormat(window.STAFF_LOCALE || 'ru-RU', { maximumFractionDigits: 2 });
    function renderVault() {
      const v = rc.data?.vault;
      if (!v) return '';
      const cur = v.foreign.map((f) => `<div class="fin-cur__item"><span class="muted jr-small">${esc(f.currency)}${f.rate ? ` · ${trRu('курс')} ${esc(fmtRate.format(f.rate))}` : ''}</span>
        <b>${esc(num(f.amount))} ${esc(f.currency)}</b>${f.thb !== null ? `<span class="muted jr-small">≈ ${esc(baht(f.thb))}</span>` : ''}</div>`).join('');
      return `<section class="fin-cur" aria-label="${trRu('Валюта в кассе')}">
        <div class="fin-cur__item fin-cur__head"><b>${trRu('Валюта в кассе')}</b><span class="muted jr-small">${trRu('отчёт бухгалтера за')} ${esc(day(v.day))}</span></div>
        <div class="fin-cur__item"><span class="muted jr-small">THB</span><b>${esc(baht(v.thb))}</b></div>
        ${cur}
        <div class="fin-cur__item fin-cur__total"><span class="jr-small">${trRu('Всего в батах')}</span><b>≈ ${esc(baht(v.total))}</b></div>
      </section>`;
    }

    /* ---------------------------------------------- Сверка с бухгалтером */

    const shiftDay = (d, n) => bkk(Date.parse(`${d}T12:00:00+07:00`) + n * DAY_MS);
    const spanDays = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY_MS);
    const monthEnd = (d) => { const [y, m] = d.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
    const fmtWeekday = new Intl.DateTimeFormat(window.STAFF_LOCALE || 'ru-RU', { timeZone: 'UTC', weekday: 'short' });
    const weekday = (d) => fmtWeekday.format(new Date(`${d}T12:00:00Z`));
    const RC_MODES = [['day', trRu('День')], ['week', trRu('Неделя')], ['month', trRu('Месяц')], ['custom', trRu('Свои даты')]];
    const OP_KIND = {
      booking: trRu('Бронь'), issue: trRu('Выдача'), return: trRu('Возврат'), swap: trRu('Замена'), extend: trRu('Продление'), service: trRu('Сервис'), expense: trRu('Расход'),
      income: trRu('Оплата'), deposit_refund: trRu('Возврат залога'), payout: trRu('Выплата'), receipt: trRu('Чек'), contract: trRu('Договор'), status: trRu('Статус')
    };
    const BAD_CARS = new Set(['diff', 'not_in_portal', 'not_in_report', 'plate_typo']);
    const badOf = (x) => x.totals.filter((t) => !t.ok).length + x.vehicles.filter((v) => BAD_CARS.has(v.status)).length + x.self.length;

    /** Дни, которые показывает полоска: день — неделя вокруг; неделя — пн–вс; месяц; свои даты (до 62 дней) */
    function rcRange() {
      const today = bkk(Date.now());
      const d = rc.day;
      const cap = (x) => (x > today ? today : x);
      if (rc.mode === 'week') {
        const from = shiftDay(d, -((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7));
        return [from, cap(shiftDay(from, 6))];
      }
      if (rc.mode === 'month') return [`${d.slice(0, 8)}01`, cap(monthEnd(d))];
      if (rc.mode === 'custom') {
        const to = cap(rc.cTo || d);
        let from = rc.cFrom && rc.cFrom <= to ? rc.cFrom : shiftDay(to, -6);
        if (spanDays(from, to) > 61) from = shiftDay(to, -61);
        return [from, to];
      }
      const to = cap(shiftDay(d, 3));
      return [shiftDay(to, -6), to];
    }

    async function loadRecon() {
      if (!rc.day) rc.day = bkk(Date.now());
      const [from, to] = rcRange();
      rc.from = from;
      rc.to = to;
      if (rc.mode === 'custom') { rc.cFrom = from; rc.cTo = to; }
      if (rc.day < from || rc.day > to) rc.day = to;
      rc.loading = true;
      ctx.rerender();
      const seqR = ++rc.seqR;
      const seqJ = ++rc.seqJ;
      const [data, j, c] = await Promise.all([api(`/finance/recon?from=${from}&to=${to}`).catch(() => null), api(`/finance/journal?day=${rc.day}`).catch(() => null),
        api(`/finance/close?day=${rc.day}`).catch(() => null)]);
      if (seqR === rc.seqR) rc.data = data;
      if (seqJ === rc.seqJ) { rc.j = j; rc.c = c; }
      if (seqR === rc.seqR && seqJ === rc.seqJ) rc.loading = false;
      ctx.rerender();
    }

    async function loadRcDay() {
      rc.loading = true;
      ctx.rerender();
      const seqJ = ++rc.seqJ;
      const [j, c] = await Promise.all([api(`/finance/journal?day=${rc.day}`).catch(() => null), api(`/finance/close?day=${rc.day}`).catch(() => null)]);
      if (seqJ !== rc.seqJ) return;
      rc.j = j;
      rc.c = c;
      rc.loading = false;
      ctx.rerender();
    }

    /** Выбрали день: внутри показанных дней — только его пары, иначе — заново и полоску */
    function pickDay(d) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d > bkk(Date.now())) return;
      rc.day = d;
      rc.cMsg = null;
      if (rc.data && d >= rc.from && d <= rc.to) loadRcDay(); else loadRecon();
    }

    /** ← → : день — на день, неделя — на неделю, месяц — на месяц */
    function stepPeriod(dir) {
      const today = bkk(Date.now());
      let d = rc.day;
      if (rc.mode === 'week') d = shiftDay(d, 7 * dir);
      else if (rc.mode === 'month') d = dir < 0 ? shiftDay(`${d.slice(0, 8)}01`, -1) : monthEnd(shiftDay(monthEnd(d), 1));
      else d = shiftDay(d, dir);
      if (d > today) d = today;
      if (rc.mode === 'day') { pickDay(d); return; }
      rc.day = d;
      loadRecon();
    }

    /** Состояние дня для полоски: сверено, сходится, сколько расхождений, нет отчёта */
    function dayState(d) {
      const s = dayStateRaw(d);
      const cl = rc.data.closes?.days?.[d];
      if (!cl) return s;
      if (cl.state === 'changed') return { ...s, tone: 'bad', text: trRu('⚠ изменился') };
      return { ...s, tone: 'done', text: cl.state === 'diff' ? `${trRu('закрыт')} ${signed(cl.diff)}` : trRu('✓ закрыт') };
    }

    function dayStateRaw(d) {
      const D = rc.data;
      const x = D.days.find((y) => y.day === d) || null;
      const chk = D.checks?.[d] || null;
      const acc = (D.acc?.[d] || []).length;
      if (x && x.status !== 'no_report') {
        const bad = badOf(x);
        return {
          report: true, x, chk, acc, tone: chk?.done ? 'done' : bad ? 'bad' : 'ok',
          text: chk?.done ? trRu('✓ сверено') : bad ? `${bad} ${bad === 1 ? trRu('не сходится') : trRu('не сходятся')}` : trRu('сходится')
        };
      }
      const today = D.today || bkk(Date.now());
      const before = !D.firstReport || d < D.firstReport;
      return {
        report: false, x, chk, acc, tone: chk?.done ? 'done' : 'none',
        text: chk?.done ? trRu('✓ сверено') : d >= shiftDay(today, -1) ? trRu('ждём отчёт') : before ? '—' : trRu('нет отчёта')
      };
    }

    function renderStrip() {
      const days = [];
      for (let d = rc.from; d <= rc.to; d = shiftDay(d, 1)) days.push(d);
      return `<div class="fin-strip" role="group" aria-label="${trRu('Дни')}">${days.map((d) => {
        const s = dayState(d);
        return `<button type="button" class="fin-strip__day fin-strip__day--${s.tone}" data-fin-rday="${d}" aria-pressed="${d === rc.day}">
          <span><b>${esc(day(d))}</b> <span class="muted jr-small">${esc(weekday(d))}</span></span>
          <span class="fin-strip__st">${esc(s.text)}</span>${s.acc ? `<span class="fin-strip__acc">🟠 ${trRu('внесла:')} ${s.acc}</span>` : ''}</button>`;
      }).join('')}</div>`;
    }

    /** 5 итогов: за день — как в отчёте; за период — сумма дней с отчётом */
    function renderTotals() {
      const D = rc.data;
      let rows;
      let title;
      if (rc.mode === 'day') {
        const s = dayState(rc.day);
        title = `${trRu('Итоги дня')} — ${day(rc.day)}`;
        if (!s.report) {
          const p = s.x?.portal;
          return `<h3 class="fin-rc__h">${esc(title)}</h3><p class="muted">${trRu('Отчёта бухгалтера за этот день нет')}${p ? ` — ${trRu('в портале: выручка')} ${esc(baht(p.revenue))}, ${trRu('расходы')} ${esc(baht(p.expenses))}` : ''}.</p>`;
        }
        rows = s.x.totals;
      } else {
        const rep = D.days.filter((x) => x.status !== 'no_report' && x.day >= rc.from && x.day <= rc.to);
        title = `${trRu('Итоги за')} ${day(rc.from)} — ${day(rc.to)} · ${trRu('дней с отчётом:')} ${rep.length} ${trRu('из')} ${spanDays(rc.from, rc.to) + 1}`;
        if (!rep.length) return `<h3 class="fin-rc__h">${esc(title)}</h3><p class="muted">${trRu('За этот период отчётов бухгалтера нет.')}</p>`;
        rows = Object.keys(RECON_KEYS).map((key) => {
          const list = rep.map((x) => x.totals.find((t) => t.key === key)).filter(Boolean);
          const a = list.reduce((sum, t) => sum + t.accountant, 0);
          const p = list.reduce((sum, t) => sum + t.portal, 0);
          return { key, accountant: a, portal: p, diff: a - p, ok: list.every((t) => t.ok) };
        });
      }
      return `<h3 class="fin-rc__h">${esc(title)}</h3><p class="muted jr-small">${trRu('Выручка, предоплаты и залоги — только наличные, которые проходят через кассу бухгалтера. Переводы и долги — ниже, отдельно.')}</p><div class="fin-totals">${rows.map((t) => `<div class="fin-total fin-total--${t.ok ? 'ok' : 'bad'}">
        <span class="fin-total__k">${esc(RECON_KEYS[t.key] || t.key)}</span>
        <span class="jr-small">🟣 ${trRu('Бухгалтер')} <b>${esc(num(t.accountant))}</b> · 🟢 ${trRu('Портал')} <b>${esc(num(t.portal))}</b></span>
        <b class="fin-total__d">${t.ok ? trRu('✓ сходится') : `${trRu('разница')} ${esc(signed(t.diff))} ฿`}</b></div>`).join('')}</div>`;
    }

    /** Что в кассу бухгалтера не попадает: переводы по счетам, оплаченное при брони, долги клиентов */
    function renderWays() {
      const list = rc.mode === 'day' ? [dayState(rc.day).x].filter((x) => x?.ways) : rc.data.days.filter((x) => x.ways && x.day >= rc.from && x.day <= rc.to);
      const all = (key) => list.flatMap((x) => x.ways[key].map((w) => ({ ...w, day: x.day })));
      const sum = (l) => l.reduce((n, x) => n + x.thb, 0);
      const line = (w) => `<li><span class="muted jr-small">${esc(day(w.day))}</span> ${esc(KIND[w.kind] || '')} ${plates(w.plates)} — <b>${esc(baht(w.thb))}</b>${w.amount && w.paid !== 'THB' ? ` <span class="muted jr-small">(${esc(num(w.amount))} ${esc(w.paid)})</span>` : ''}${w.who ? ` <span class="muted jr-small">${esc(w.who)}</span>` : ''}</li>`;
      const block = (name, l) => (l.length ? `<details class="fin-way"><summary>${esc(name)} — <b>${esc(baht(sum(l)))}</b> <span class="muted jr-small">(${l.length})</span></summary><ul class="fin-list">${l.map(line).join('')}</ul></details>` : '');
      const transfers = all('transfer');
      const accounts = [...new Set(transfers.map((w) => `${w.account}|${w.currency}`))]
        .map((k) => { const [account, currency] = k.split('|'); return { name: `${WAY_ACCOUNT[account] || account} · ${currency}`, items: transfers.filter((w) => w.account === account && w.currency === currency) }; })
        .sort((x, y) => sum(y.items) - sum(x.items));
      const body = `${accounts.map((a) => block(a.name, a.items)).join('')}${block(trRu('Оплачено раньше, при брони'), all('early'))}${block(trRu('Клиент ещё должен'), all('debt'))}`;
      if (!body) return '';
      return `<details class="fin-ways" open><summary><b>↗ ${trRu('Мимо кассы бухгалтера')}</b>${transfers.length ? ` · ${trRu('переводы')} ${esc(baht(sum(transfers)))}` : ''}</summary>
        <p class="muted jr-small">${trRu('Этих денег в отчёте бухгалтера нет и быть не должно: в выручку портала они входят, в сравнение с кассой — нет.')}</p>${body}</details>`;
    }

    const jMoney = (x) => {
      if (x.src === 'acc') {
        const foreign = x.currency && x.currency !== 'THB' ? ` ≈ ${baht(x.thb)}` : '';
        const how = x.type === 'expense' ? '' : x.inCash ? trRu(' · в кассу') : x.method === 'transfer' ? trRu(' · перевод') : '';
        return `${num(x.amount)} ${x.currency || 'THB'}${foreign}${how}`;
      }
      if (x.money) {
        const m = x.money;
        const parts = [m.revenue && `${trRu('выручка')} ${baht(m.revenue)}`, m.prepaid && `${trRu('предоплата')} ${baht(m.prepaid)}`, m.deposit && `${trRu('залог')} ${baht(m.deposit)}`,
          m.returned && `${trRu('вернули')} ${baht(m.returned)}`, m.received && !m.revenue && !m.prepaid && !m.deposit && `${trRu('получено')} ${baht(m.received)}`].filter(Boolean);
        return `${parts.join(' · ') || '—'}${x.method === 'cash' ? trRu(' · наличные') : x.method === 'transfer' ? trRu(' · перевод') : ''}`;
      }
      return baht(x.thb);
    };
    const jSrc = (x) => {
      if (x.src === 'acc') return '<span class="fin-src fin-src--acc">🟣 ' + trRu('Отчёт бухгалтера') + '</span>';
      if (x.byAcc) return '<span class="fin-src fin-src--mine">🟠 ' + trRu('Бухгалтер в портале') + '</span>';
      return `<span class="fin-src fin-src--grp">🟢 ${x.portal ? trRu('Портал') : trRu('Группа')}</span>`;
    };
    const jBadge = (s) => (J_STATUS[s] ? `<span class="jr-small ${J_STATUS[s][1]}">${esc(J_STATUS[s][0])}</span>` : '');
    function jItem(x) {
      const what = [x.title && trRu(x.title), x.category && trRu(x.category), x.vehicle].filter(Boolean).join(' · ');
      const src = x.src === 'group' && x.text ? `<details class="fin-ai-src"><summary>${trRu('текст')}</summary><pre class="fin-template">${esc(x.text)}</pre></details>` : x.text && x.src === 'acc' ? `<span class="muted jr-small">«${esc(x.text)}»</span>` : '';
      return `<li class="fin-j${J_BAD.has(x.status) ? ' fin-j--bad' : ''}">
        <div>${jSrc(x)} <span class="muted jr-small">${x.src === 'acc' ? trRu('из отчёта за день') : esc(when(x.at))}${x.author && x.src === 'group' ? ` · ${esc(x.author)}` : ''}</span> ${plates(x.plates)} ${jBadge(x.status)}</div>
        <div><b>${esc(what)}</b> — ${esc(jMoney(x))}${x.src === 'group' && x.plates?.[0] && !x.portal ? journalLink(x.plates[0]) : ''}</div>${waysLine(x.ways)}${cashDayLine(x)}${src}
      </li>`;
    }

    /** «в кассу 19 360 ฿ · при брони 10 000 ฿» — если не вся сумма операции прошла через кассу */
    const waysLine = (w) => {
      if (!w || !(w.transfer || w.early || w.debt)) return '';
      const parts = [w.cash && `${trRu('в кассу')} ${baht(w.cash)}`, w.transfer && `${trRu('переводом')} ${baht(w.transfer)}`, w.early && `${trRu('раньше, при брони')} ${baht(w.early)}`, w.debt && `${trRu('клиент должен')} ${baht(w.debt)}`].filter(Boolean);
      return `<div class="muted jr-small">↗ ${esc(parts.join(' · '))}</div>`;
    };
    const cashDayLine = (x) => (x.cashDay ? `<div class="muted jr-small">↔ ${trRu('в кассе')} ${esc(day(x.cashDay))}</div>` : '');
    const itemLine = (x, withTime) => `<li>${esc([x.title && trRu(x.title), x.category && trRu(x.category)].filter(Boolean).join(' · '))}: <b>${esc(jMoney(x))}</b>${withTime ? ` <span class="muted jr-small">${esc(when(x.at))}${x.author ? ` · ${esc(x.author)}` : ''}</span>` : ''}${waysLine(x.ways)}${cashDayLine(x)}</li>`;
    const cellOf = (list, withTime) => (list.length ? `<ul class="fin-jcell">${list.map((x) => itemLine(x, withTime)).join('')}</ul>` : '<span class="muted">—</span>');

    /** Пары за день: машина — отчёт бухгалтера, группа и портал, что внесла бухгалтер, итог; расходы — одной строкой */
    function pairsTable(j) {
      const L = { car: trRu('Машина / статья'), acc: trRu('Отчёт бухгалтера'), grp: trRu('Группа и портал'), mine: trRu('Внесла бухгалтер'), res: trRu('Итог') };
      const row = (name, a, g, m, res, cls = '') => `<tr class="${cls}"><td data-label="${L.car}">${name}</td><td data-label="🟣 ${L.acc}">${a}</td><td data-label="🟢 ${L.grp}">${g}</td><td data-label="🟠 ${L.mine}">${m}</td><td data-label="${L.res}">${res}</td></tr>`;
      const notMine = (l) => l.filter((x) => !x.byAcc);
      const mine = (l) => l.filter((x) => x.byAcc);
      const body = [];
      for (const r of j.rows.filter((x) => x.type === 'vehicle' && (!rc.onlyBad || J_BAD.has(x.status)))) {
        const name = `<b>${esc(r.title || '—')}</b><div>${plates(r.plates)}${r.otherPlate ? (' <span class="muted jr-small">' + trRu('(номер расходится)') + '</span>') : ''}</div>`;
        body.push(row(name, cellOf(r.acc, false), cellOf(notMine(r.group), true), cellOf(mine(r.group), true),
          `${jBadge(r.status)}${J_BAD.has(r.status) && r.plates?.[0] ? journalLink(r.plates[0]) : ''}`, J_BAD.has(r.status) ? 'fin-j--bad' : ''));
      }
      const exp = j.rows.filter((x) => x.type === 'expense');
      const bad = exp.filter((x) => J_BAD.has(x.status)).length;
      if (exp.length && (!rc.onlyBad || bad)) {
        const accL = exp.flatMap((x) => x.acc);
        const total = (l) => l.reduce((sum, x) => sum + (x.thb || 0), 0);
        const cats = {};
        for (const x of accL) { const c = x.category ? trRu(x.category) : trRu('другое'); cats[c] = (cats[c] || 0) + (x.thb || 0); }
        const sumCell = (l, extra = '') => (l.length ? `<b>${esc(baht(total(l)))}</b> <span class="muted jr-small">(${l.length})</span>${extra}` : '<span class="muted">—</span>');
        const catLine = Object.keys(cats).length ? `<div class="muted jr-small">${esc(Object.entries(cats).map(([c, v]) => `${c} ${num(v)}`).join(' · '))}</div>` : '';
        body.push(row(`<b>${trRu('Расходы')}</b><div class="muted jr-small">${trRu('строк в отчёте:')} ${accL.length}</div>`, sumCell(accL, catLine),
          sumCell(notMine(exp.flatMap((x) => x.group))), sumCell(mine(exp.flatMap((x) => x.group))),
          bad ? `<span class="jr-small fin-less">⚠ ${trRu('без пары:')} ${bad}</span>` : `<span class="jr-small fin-ok">${trRu('✓ все в паре')}</span>`, bad ? 'fin-j--bad' : ''));
        const list = exp.filter((x) => !rc.onlyBad || J_BAD.has(x.status));
        const side = (l) => (l.length ? esc(l.map((x) => `${jMoney(x)}${x.byAcc ? ` (${trRu('внесла бухгалтер')})` : ''}`).join(', ')) : '—');
        body.push(`<tr class="fin-exp-more"><td colspan="5"><details><summary>${trRu('Расходы по строкам')} (${list.length})</summary><ul class="fin-list">${list.map((x) => `<li>${jBadge(x.status)} ${esc(trRu(x.title || '') || trRu('Расход'))}: 🟣 ${side(x.acc)} · 🟢 ${side(x.group)}</li>`).join('')}</ul></details></td></tr>`);
      }
      if (!rc.onlyBad) {
        for (const r of j.rows.filter((x) => ['info', 'off', 'other'].includes(x.type))) {
          body.push(row(`<b>${esc(trRu(r.title))}</b>${r.type !== 'info' ? `<div>${plates([...new Set([...r.group, ...r.acc].flatMap((x) => x.plates))])}</div>` : ''}`, cellOf(r.acc, false), cellOf(notMine(r.group), true), cellOf(mine(r.group), true), jBadge(r.status)));
        }
      }
      if (!body.length) return `<p class="muted">${rc.onlyBad ? trRu('Расхождений нет.') : trRu('За этот день денег нет ни в отчёте, ни в портале.')}</p>`;
      return `<div class="table-wrap"><table class="fin-table fin-table--stack fin-pairs"><thead><tr><th>${L.car}</th><th>🟣 ${L.acc}</th><th>🟢 ${L.grp}</th><th>🟠 ${L.mine}</th><th>${L.res}</th></tr></thead>
        <tbody>${body.join('')}</tbody></table></div>`;
    }

    /** Что бухгалтер сама внесла в портал за день (и за какие ещё дни периода) */
    function accBlock(j) {
      const list = j.accOps || [];
      const other = Object.entries(rc.data?.acc || {}).filter(([d]) => d !== rc.day).sort(([a], [b]) => a.localeCompare(b));
      const elsewhere = other.length ? `${trRu('Её записи есть за:')} ${other.map(([d, l]) => `<button type="button" class="link" data-fin-rday="${d}">${esc(day(d))}</button> (${l.length})`).join(', ')}.` : '';
      if (!list.length) return `<p class="muted jr-small fin-acc">🟠 ${trRu('Бухгалтер в портале за этот день ничего не вносила.')} ${elsewhere}</p>`;
      const off = list.filter((x) => x.state === 'cancelled').length;
      const money = (x) => [x.moneyIn && `${trRu('приход')} ${baht(x.moneyIn)}`, x.moneyOut && `${x.kind === 'deposit_refund' ? trRu('вернули') : trRu('расход')} ${baht(x.moneyOut)}`].filter(Boolean).join(' · ') || '—';
      return `<details class="fin-acc" open><summary>🟠 <b>${trRu('Бухгалтер внесла в портал за этот день:')} ${list.length}</b>${off ? ` · ${trRu('отменено:')} ${off}` : ''}</summary>
        <ul class="fin-list">${list.map((x) => `<li${x.state === 'cancelled' ? ' class="fin-acc__off"' : ''}><span class="muted jr-small">${esc(when(x.at))}</span>
          <b>${esc(OP_KIND[x.kind] || x.kind)}</b> ${plates(x.plates)} ${esc(x.vehicle || '')} — ${esc(money(x))}
          ${x.state === 'cancelled' ? `<span class="pill">${trRu('отменено')}</span>` : ''}${x.note ? ` <span class="muted jr-small">«${esc(x.note)}»</span>` : ''}</li>`).join('')}</ul>
        ${elsewhere ? `<p class="muted jr-small">${elsewhere}</p>` : ''}</details>`;
    }

    /** Строка об отчёте: кто, когда, файл, касса; ошибки в самом отчёте; кнопки владельцу */
    function reportInfo(j) {
      const r = j.report;
      if (!r) return '';
      const self = j.self?.length ? `<div class="fin-warn">⚠️ <b>${trRu('Ошибки в самом отчёте')}</b><ul>${j.self.map((i) => `<li>${esc(RECON_SELF[i.code] ? RECON_SELF[i.code]({ ...i, expected: baht(i.expected), actual: baht(i.actual) }) : i.code)}</li>`).join('')}</ul></div>` : '';
      const unsure = r.unsure?.length ? `<p class="muted jr-small">❓ ${trRu('ИИ не уверен:')} ${esc(r.unsure.join(' · '))}</p>` : '';
      const btns = rc.data?.canManage ? ` <button type="button" class="link jr-small" data-fin-reparse="${r.id}">${trRu('разобрать заново')}</button>
        <button type="button" class="link jr-small" data-fin-notreport="${r.id}">${trRu('это не отчёт')}</button>` : '';
      return `<p class="muted jr-small">🟣 ${trRu('Отчёт:')} ${esc(r.author || '—')}, ${esc(when(r.at))}${r.source === 'upload' ? trRu(' (загружен вручную)') : r.source === 'portal' ? trRu(' (Daily Report в портале)') : ''}${r.file ? ` · <a href="/api/staff/finance/recon/file?id=${r.id}" target="_blank" rel="noopener">${trRu('открыть отчёт')}</a>` : ''}
        · ${trRu('касса')} ${esc(baht(r.vault))} → ${esc(baht(r.closing))}${r.foreign.length ? ` · ${trRu('валюта:')} ${esc(r.foreign.map((f) => `${num(f.amount)} ${f.currency}`).join(', '))}` : ''}${r.handover ? ` · ${trRu('внесено в кассу не как выручка:')} ${esc(baht(r.handover))}` : ''}${btns}</p>${self}${unsure}`;
    }

    /* ------------------------------------------- Закрытие дня (бухгалтер) */

    // Три источника цифры: отчёт бухгалтера, рабочая группа, портал; m — своя сумма
    const CL_SRC = [['r', trRu('Отчёт бухгалтера')], ['g', trRu('Рабочая группа')], ['p', trRu('Портал')]];
    const CL_PICK = { r: trRu('отчёт'), g: trRu('группа'), p: trRu('портал'), m: trRu('своя сумма') };
    const CUR_NAME = { THB: trRu('Наличные, ฿'), USD: trRu('Доллары, $'), EUR: trRu('Евро, €') };
    const CL_FIELD = { income: trRu('Приход'), expense: trRu('Расход'), transfers: trRu('Переводы'), owner: trRu('Деньги владельца'), report: trRu('Отчёт бухгалтера') };
    const CL_ERR = {
      no_pick: trRu('Выберите цифру в каждой строке или впишите свою.'),
      no_source: trRu('У выбранного источника нет цифры — выберите другой или впишите свою.'),
      bad_value: trRu('Проверьте свою сумму: нужно число.'),
      comment_needed: trRu('Касса не сходится — напишите в комментарии, почему.'),
      edit_comment_needed: trRu('Напишите комментарий: что исправили и почему.'),
      month_closed: trRu('Месяц закрыт. Исправить день можно, когда владелец или админ откроет месяц.'),
      check_not_allowed: trRu('Закрывать день может бухгалтер, владелец или админ.'),
      bad_key: trRu('Нельзя закрыть день, который ещё не наступил.'),
      days_open: trRu('Не все дни месяца закрыты:'),
      days_changed: trRu('Есть дни, изменившиеся после закрытия:'),
      month_not_over: trRu('Месяц ещё не закончился.'),
      owner_only: trRu('Открыть месяц может только владелец или админ.')
    };
    const CL_ACTION = { close: trRu('Закрыт'), edit: trRu('Исправлен'), month: trRu('Месяц закрыт'), unmonth: trRu('Месяц открыт') };
    const fieldName = (f) => (f.startsWith('cash.') ? CUR_NAME[f.slice(5)] || f.slice(5) : CL_FIELD[f] || f);
    const isForeign = (f) => f.startsWith('cash.') && f !== 'cash.THB';
    const fmtField = (f, v) => (isForeign(f) ? `${num(v)} ${f.slice(5)}` : baht(v));
    const parseNum = (v) => {
      const t = String(v ?? '').replace(/[\s,]/g, '');
      const n = Number(t);
      return t !== '' && Number.isFinite(n) ? n : null;
    };

    /** Цифра источника: приход и расход — три источника, касса — из отчёта, переводы — портал */
    function srcVal(C, f, src) {
      if (f === 'income' || f === 'expense') return C[f][src] ?? null;
      if (f === 'transfers') return src === 'p' ? C.transfers.p : null;
      return src === 'r' ? C.report?.cash?.[f.slice(5)] ?? null : null;
    }
    const recPick = (rec, f) => (f.startsWith('cash.') ? rec.picks.cash?.[f.slice(5)] : rec.picks[f]) || null;
    const recVal = (rec, f) => (f.startsWith('cash.') ? rec.values.cash?.[f.slice(5)] ?? null : rec.values[f] ?? null);
    const clFields = (C) => ['income', 'expense', ...C.cashKeys.map((c) => `cash.${c}`), 'transfers'];

    /** Выбор бухгалтера по дню: новый — пусто (валюта без цифры в отчёте — 0), закрытый — как закрыли */
    function fillFromRecord(d, rec) {
      d.picks = {};
      d.own = {};
      for (const f of ['income', 'expense', 'transfers', ...Object.keys(rec.values.cash || {}).map((c) => `cash.${c}`)]) {
        d.picks[f] = recPick(rec, f);
        d.own[f] = String(recVal(rec, f) ?? '');
      }
      d.owner = { out: String(rec.owner?.out ?? 0), in: String(rec.owner?.in ?? 0) };
    }
    function clDraft(C) {
      if (rc.cd[C.day]) return rc.cd[C.day];
      const d = { picks: {}, own: {}, owner: { out: String(C.owner.out), in: String(C.owner.in) }, comment: '', edit: false };
      if (C.record) fillFromRecord(d, C.record);
      else {
        for (const c of C.cashKeys) if (c !== 'THB' && (C.report?.cash?.[c] ?? null) === null) { d.picks[`cash.${c}`] = 'm'; d.own[`cash.${c}`] = '0'; }
        if (C.transfers.p === null) d.picks.transfers = 'm';
      }
      rc.cd[C.day] = d;
      return d;
    }
    const isLocked = (C, d) => !C.canClose || Boolean(C.record && !d.edit);
    const pickOf = (C, d, f) => (C.record && !d.edit ? recPick(C.record, f) : d.picks[f] || null);
    function clValue(C, d, f) {
      if (C.record && !d.edit) return recVal(C.record, f);
      const pick = d.picks[f];
      if (pick === 'm') return parseNum(d.own[f]);
      return pick ? srcVal(C, f, pick) : null;
    }

    /** Итоги: касса общая, должно быть, разница, прибыль, операционная (закрытый день — как закрыли) */
    function clTotals(C, d) {
      const rec = C.record;
      if (rec && !d.edit) {
        const t = rec.totals || {};
        return { inc: rec.values.income, exp: rec.values.expense, total: t.cash, prev: t.prev, expected: t.expected, diff: t.diff, profit: t.profit, op: t.operational, own: rec.owner || { out: 0, in: 0 }, dep: rec.deposits || C.deposits, sold: rec.sold || 0 };
      }
      const rates = C.rates || {};
      const inc = clValue(C, d, 'income');
      const exp = clValue(C, d, 'expense');
      const tr = clValue(C, d, 'transfers');
      const parts = C.cashKeys.map((c) => { const v = clValue(C, d, `cash.${c}`); return v === null ? null : v * (c === 'THB' ? 1 : rates[c] || 0); });
      const total = tr !== null && parts.every((x) => x !== null) ? Math.round(parts.reduce((sum, x) => sum + x, 0) + tr) : null;
      const own = { out: parseNum(d.owner.out) ?? 0, in: parseNum(d.owner.in) ?? 0 };
      const dep = C.deposits;
      const prev = C.prev ? C.prev.total : null;
      const expected = prev !== null && inc !== null && exp !== null ? Math.round(prev + inc - exp + (C.sold || 0) + dep.taken - dep.returned - own.out + own.in) : null;
      return {
        inc, exp, total, prev, expected, diff: total !== null && expected !== null ? total - expected : null,
        profit: inc !== null && exp !== null ? Math.round(inc - exp + dep.withheld) : null, op: total !== null ? total - dep.held : null, own, dep, sold: C.sold || 0
      };
    }

    function clNote(C, f, src, v) {
      if (f === 'income' || f === 'expense') {
        if (src === 'r') return v === null ? trRu('отчёта нет') : '';
        const n = C[f].n?.[src] || 0;
        return n ? `${trRu('записей:')} ${n}` : trRu('записей нет');
      }
      if (f === 'transfers') {
        if (src === 'r') return trRu('в отчёте переводов нет');
        if (src === 'p') return v === null ? trRu('нет остатка за прошлый день') : `${trRu('вчера')} ${num(C.transfers.prev)} + ${num(C.transfers.in)} − ${num(C.transfers.out)}`;
        return '';
      }
      if (src !== 'r') return '';
      if (v === null) return trRu('нет в отчёте');
      return f === 'cash.THB' ? trRu('Total в отчёте') : `= ${baht(v * (C.rates?.[f.slice(5)] || 0))}`;
    }

    function clCell(C, d, f, src, lock) {
      const label = `<span class="fin-cl__src"><i class="fin-cl__dot fin-cl__dot--${src}"></i>${esc(CL_SRC.find(([k]) => k === src)[1])}</span>`;
      const v = srcVal(C, f, src);
      const note = clNote(C, f, src, v);
      if (v === null) return `<div class="fin-cl__c">${label}<span class="fin-cl__v fin-cl__v--none"><b>—</b>${note ? `<small>${esc(note)}</small>` : ''}</span></div>`;
      const differs = ['r', 'g', 'p'].map((k) => srcVal(C, f, k)).some((x) => x !== null && Math.abs(x - v) >= 1);
      const picked = pickOf(C, d, f) === src;
      return `<div class="fin-cl__c">${label}<button type="button" class="fin-cl__v${picked ? ' is-pick' : ''}${differs ? ' is-diff' : ''}" data-fin-cl-pick="${f}:${src}" aria-pressed="${picked}"${lock ? ' disabled' : ''}>
        <b>${esc(fmtField(f, v))}</b>${note ? `<small>${esc(note)}</small>` : ''}</button></div>`;
    }

    function clRes(C, d, f, lock) {
      const pick = pickOf(C, d, f);
      const v = clValue(C, d, f);
      if (lock) return v === null ? '<span class="muted">—</span>' : `<b>${esc(fmtField(f, v))}</b>${pick ? `<small>${esc(CL_PICK[pick] || '')}</small>` : ''}`;
      if (pick === 'm') {
        return `<input class="search fin-cl__own" type="text" inputmode="decimal" data-fin-cl-own="${f}" value="${esc(d.own[f] ?? '')}" placeholder="${isForeign(f) ? esc(f.slice(5)) : '฿'}" aria-label="${esc(trRu('Своя сумма'))}: ${esc(fieldName(f))}">
          <small>${trRu('своя сумма')} · <button type="button" class="link" data-fin-cl-pick="${f}:">${trRu('отмена')}</button></small>`;
      }
      if (pick && v !== null) return `<b>${esc(fmtField(f, v))}</b><small><span class="fin-done">✓ ${esc(CL_PICK[pick])}</span> · <button type="button" class="link" data-fin-cl-pick="${f}:m">${trRu('своя сумма')}</button></small>`;
      return `<span class="fin-less">${trRu('Выберите цифру')}</span><small><button type="button" class="link" data-fin-cl-pick="${f}:m">${trRu('или впишите свою')}</button></small>`;
    }

    const clRow = (C, d, f, name, note, lock) => `<div class="fin-cl__row"><div class="fin-cl__lbl"><b>${name}</b>${note ? `<small>${esc(note)}</small>` : ''}</div>
      ${['r', 'g', 'p'].map((src) => clCell(C, d, f, src, lock)).join('')}<div class="fin-cl__res">${clRes(C, d, f, lock)}</div></div>`;

    /** Что изменилось после закрытия: строки «было → стало» */
    function clChanged(C) {
      if (!C.changed?.length) return '';
      const line = (x) => (x.key === 'report' ? trRu('пришёл другой отчёт бухгалтера')
        : `${CL_FIELD[x.key]} · ${CL_PICK[x.src]}: ${trRu('было')} ${x.was === null ? '—' : baht(x.was)}, ${trRu('стало')} ${x.now === null ? '—' : baht(x.now)}`);
      return `<div class="fin-warn">⚠️ <b>${trRu('Изменился после закрытия')}</b><ul>${C.changed.map((x) => `<li>${esc(line(x))}</li>`).join('')}</ul>
        <span class="jr-small">${trRu('Нажмите «Исправить», выберите цифру и напишите комментарий.')}</span></div>`;
    }

    /** Деньги владельца: взял и внёс — не приход и не расход, строка в проверке кассы */
    function clOwner(C, d, lock, T) {
      const items = (C.owner.items || []).map((x) => `${x.src === 'p' ? trRu('портал') : trRu('группа')}: ${x.text || '—'} — ${baht(x.thb)}`);
      const list = items.length ? `<small class="muted">${esc(items.join(' · '))}</small>` : '';
      const field = (k, label) => (lock ? `<span>${esc(label)} <b>${esc(baht(T.own[k]))}</b></span>`
        : `<label class="fin-cl__ownerf">${esc(label)} <input class="search" type="text" inputmode="decimal" data-fin-cl-owner="${k}" value="${esc(d.owner[k])}"> ฿</label>`);
      return `<div class="fin-cl__owner"><div><b>${trRu('Деньги владельца')}</b> <small class="muted">${trRu('не приход и не расход — отдельная строка в проверке кассы')}</small></div>
        <div class="fin-cl__ownerrow">${field('out', trRu('взял из кассы'))}${field('in', trRu('внёс в кассу'))}</div>${list}</div>`;
    }

    /** Что считает портал: залоги в кассе, операционная касса, прибыль, проверка кассы */
    function clCalc(C, T) {
      const dep = T.dep;
      const box = (k, v, small) => `<div><span class="fin-cl__k">${esc(k)} <em class="pill">${trRu('портал')}</em></span><b class="fin-cl__big">${v}</b>${small}</div>`;
      const prevDay = day(C.prev?.day || shiftDay(C.day, -1));
      const check = T.diff === null || T.diff === undefined
        ? `<b class="fin-cl__big">—</b><small>${T.prev === null || T.prev === undefined ? esc(trRu('Нет принятой кассы за {day} — закройте сначала его.', { day: prevDay })) : trRu('нужны приход, расход и вся касса')}</small>`
        : `<b class="fin-cl__big ${Math.abs(T.diff) >= 1 ? 'fin-less' : 'fin-done'}">${Math.abs(T.diff) >= 1 ? `${esc(signed(T.diff))} ฿` : trRu('✓ сходится')}</b>
          <small>${trRu('вчера')} ${num(T.prev)} + ${trRu('приход')} ${num(T.inc)} − ${trRu('расход')} ${num(T.exp)}${T.sold ? ` + ${trRu('продажа техники')} ${num(T.sold)}` : ''} + ${trRu('залоги взяли')} ${num(dep.taken)} − ${trRu('вернули')} ${num(dep.returned)}${T.own.out || T.own.in ? ` − ${trRu('владелец взял')} ${num(T.own.out)} + ${trRu('внёс')} ${num(T.own.in)}` : ''} = ${num(T.expected)} ฿</small>`;
      const src = C.deposits.src;
      const srcLine = (k) => [src.r && `${CL_PICK.r} ${num(src.r[k])}`, `${CL_PICK.g} ${num(src.g[k])}`, `${CL_PICK.p} ${num(src.p[k])}`].filter(Boolean).join(' · ');
      return `<div class="fin-cl__calc">
        ${box(trRu('Залоги в кассе'), esc(baht(dep.held)), `<small>${trRu('машин с залогом:')} ${dep.heldCars}</small><small>${trRu('за день: взяли')} ${num(dep.taken)} · ${trRu('вернули')} ${num(dep.returned)} · ${trRu('удержали')} ${num(dep.withheld)}</small>`)}
        ${box(trRu('Операционная касса'), T.op === null || T.op === undefined ? '—' : esc(baht(T.op)), `<small>${trRu('касса общая − залоги')}</small>`)}
        ${box(trRu('Прибыль за день'), T.profit === null || T.profit === undefined ? '—' : esc(baht(T.profit)), `<small>${trRu('приход − расход + удержано из залогов')}</small>`)}
        <div><span class="fin-cl__k">${trRu('Проверка кассы')} <em class="pill">${trRu('портал')}</em></span>${check}</div>
      </div>
      <p class="muted jr-small">${trRu('Залоги взяли:')} ${esc(srcLine('in'))}; ${trRu('вернули:')} ${esc(srcLine('out'))}. ${trRu('Одна и та же машина в разных источниках считается один раз.')}</p>`;
    }

    /** История правок дня — владельцу и админу */
    function clHistory(C) {
      if (!C.canHistory || !C.history?.length) return '';
      const vals = (x) => (x ? `${trRu('приход')} ${num(x.values?.income)}, ${trRu('расход')} ${num(x.values?.expense)}, ${trRu('касса')} ${num(x.totals?.cash)}` : '—');
      return `<details class="fin-ai-src"><summary>${trRu('История дня')} (${C.history.length})</summary><ul class="fin-list">${C.history.map((h) => `<li>
        <b>${esc(CL_ACTION[h.action] || h.action)}</b> — ${esc(h.by || '—')}, ${esc(when(h.at))}${h.comment ? ` — «${esc(h.comment)}»` : ''}
        ${h.action === 'edit' ? `<div class="muted jr-small">${trRu('было:')} ${esc(vals(h.before))}<br>${trRu('стало:')} ${esc(vals(h.after))}</div>` : `<div class="muted jr-small">${esc(vals(h.after))}</div>`}</li>`).join('')}</ul></details>`;
    }

    /** «Закрытие дня»: три цифры × три источника, касса по валютам, что считает портал, закрыть или исправить */
    function closeBlock() {
      const C = rc.c && rc.c.day === rc.day ? rc.c : null;
      const title = `<h3 class="fin-rc__h">${esc(trRu('Закрытие дня — {day}', { day: day(rc.day) }))}</h3>`;
      if (!C) return `<div class="fin-cl">${title}<p class="muted">${rc.loading ? trRu('Загружаем…') : trRu('Нет данных.')}</p></div>`;
      const d = clDraft(C);
      const rec = C.record;
      const lock = isLocked(C, d);
      const T = clTotals(C, d);
      const st = rec ? `<b class="fin-done">✅ ${trRu('Закрыт:')} ${esc(rec.by || '—')}, ${esc(when(rec.at))}</b>${rec.edits ? ` · ${trRu('исправлений:')} ${rec.edits}` : ''}${rec.comment ? ` — «${esc(rec.comment)}»` : ''}`
        : `<b>⏳ ${trRu('День не закрыт')}</b>`;
      const chk = (rc.j && rc.j.day === rc.day ? rc.j.check : rc.data?.checks?.[rc.day]) || null;
      const old = chk ? `<p class="muted jr-small">${trRu('Старая отметка «сверено»:')} ${chk.done ? '✓' : '—'} ${esc(chk.by || '')}, ${esc(when(chk.at))}${chk.comment ? ` — «${esc(chk.comment)}»` : ''}</p>` : '';
      const head = `<div class="fin-cl__row fin-cl__head"><div>${trRu('Что сверяем')}</div>${CL_SRC.map(([k, n]) => `<div><i class="fin-cl__dot fin-cl__dot--${k}"></i>${esc(n)}</div>`).join('')}<div>${trRu('Выбор бухгалтера')}</div></div>`;
      const cashRows = C.cashKeys.map((c) => clRow(C, d, `cash.${c}`, esc(CUR_NAME[c] || c), c === 'THB' ? trRu('сейф: Total в отчёте') : `${trRu('курс дня')} ${C.rates?.[c] ?? '—'} ฿`, lock)).join('');
      const sec = `<div class="fin-cl__sec"><b><span class="fin-cl__n">3</span>${trRu('Касса общая на конец дня')}</b><b>${T.total === null || T.total === undefined ? `<span class="fin-less">${trRu('выберите все строки кассы')}</span>` : esc(baht(T.total))}</b>
        ${C.ledger?.total ? `<small class="muted">${trRu('Касса вместе с деньгами у сотрудников:')} ${esc(baht(C.ledger.total))}</small>` : ''}</div>`;
      let foot = '';
      if (C.canClose) {
        if (rec && C.monthClosed) foot = `<p class="muted jr-small">${trRu('Месяц закрыт — исправить день можно, когда владелец или админ откроет месяц.')}</p>`;
        else if (rec && !d.edit) foot = `<div class="fin-disc-btns"><button type="button" class="btn btn--small" data-fin-cl-edit>✏️ ${trRu('Исправить')}</button></div>`;
        else {
          const need = rec ? trRu('Комментарий: что исправили и почему (обязательно)') : T.diff && Math.abs(T.diff) >= 1 ? trRu('Комментарий: почему касса не сходится (обязательно)') : trRu('Комментарий (необязательно)');
          foot = `<label class="field fin-check__label">${esc(need)}<input class="search" type="text" maxlength="300" value="${esc(d.comment)}" data-fin-cl-comment></label>
            <div class="fin-disc-btns"><button type="button" class="btn btn--primary" data-fin-cl-save>${rec ? `💾 ${trRu('Сохранить исправление')}` : `🔒 ${esc(trRu('Закрыть {day}', { day: day(C.day) }))}`}</button>
            ${rec ? `<button type="button" class="btn btn--small" data-fin-cl-cancel>${trRu('Отмена')}</button>` : ''}</div>`;
        }
      }
      return `<div class="fin-cl${rec && !d.edit ? ' fin-cl--closed' : ''}">${title}
        <div class="fin-cl__st">${st}</div>${clChanged(C)}
        <p class="muted jr-small">${trRu('Нажмите на верную цифру или впишите свою. Портал сам ничего не выбирает. Всё — по дате операции.')}</p>
        <div class="fin-cl__grid">${head}
          ${clRow(C, d, 'income', `<span class="fin-cl__n">1</span>${trRu('Приход за день')}`, trRu('аренда, продления, доставка, допы — без залогов'), lock)}
          ${clRow(C, d, 'expense', `<span class="fin-cl__n">2</span>${trRu('Расход за день')}`, trRu('расходы компании — без залогов и денег владельца'), lock)}
          ${sec}${cashRows}
          ${clRow(C, d, 'transfers', esc(trRu('Переводы на счёте, ฿')), trRu('остаток на счёте компании'), lock)}
        </div>
        ${clOwner(C, d, lock, T)}
        ${clCalc(C, T)}
        ${foot}${status(rc.cMsg)}${clHistory(C)}${old}
      </div>`;
    }

    /** Набранное в «Закрытии дня» — в черновик (перед перерисовкой и перед сохранением) */
    function syncClose() {
      const C = rc.c;
      const d = C && rc.cd[C.day];
      if (!d) return;
      for (const el of document.querySelectorAll('[data-fin-cl-own]')) d.own[el.dataset.finClOwn] = el.value;
      for (const el of document.querySelectorAll('[data-fin-cl-owner]')) d.owner[el.dataset.finClOwner] = el.value;
      const box = document.querySelector('[data-fin-cl-comment]');
      if (box) d.comment = box.value;
    }

    const clErr = (err) => {
      const base = CL_ERR[err.code] || trRu('Не удалось сохранить.');
      if (!err.detail) return base;
      if (err.code === 'days_open' || err.code === 'days_changed') return `${base} ${err.detail.split(', ').map(day).join(', ')}`;
      return `${base} (${fieldName(err.detail)})`;
    };

    async function saveClose() {
      syncClose();
      const C = rc.c;
      const d = C && rc.cd[C.day];
      if (!d) return;
      const body = { day: C.day, picks: { cash: {} }, values: { cash: {} }, owner: { out: d.owner.out, in: d.owner.in }, comment: d.comment };
      for (const f of clFields(C)) {
        const [k, c] = f.split('.');
        if (c) { body.picks.cash[c] = d.picks[f] || null; body.values.cash[c] = d.own[f] ?? null; } else { body.picks[k] = d.picks[f] || null; body.values[k] = d.own[f] ?? null; }
      }
      try {
        const r = await send('/finance/close', JSON.stringify(body), 'application/json');
        delete rc.cd[C.day];
        rc.c = r;
        rc.cMsg = { kind: 'ok', text: C.record ? trRu('✓ Исправление сохранено.') : trRu('✓ День закрыт.') };
      } catch (err) {
        rc.cMsg = { kind: 'error', text: clErr(err) };
        ctx.rerender();
        return;
      }
      await loadRecon();
    }

    async function saveMonth(month, close) {
      let comment = '';
      if (!close) {
        comment = window.prompt(trRu('Почему открываете месяц? Комментарий попадёт в историю.')) || '';
        if (!comment.trim()) return;
      } else if (!window.confirm(trRu('Закрыть {month}? Дни месяца нельзя будет исправить, пока месяц не откроют.', { month: monthName(month) }))) return;
      try {
        await send('/finance/close/month', JSON.stringify({ month, close, comment }), 'application/json');
        rc.cMsg = { kind: 'ok', text: close ? trRu('✓ Месяц закрыт.') : trRu('✓ Месяц открыт.') };
      } catch (err) {
        rc.cMsg = { kind: 'error', text: clErr(err) };
      }
      await loadRecon();
      api('/finance/now').then((x) => { st.now = x; ctx.rerender(); }).catch(() => null);
    }

    /** Месяц выбранного дня: сколько дней закрыто, итоги из принятых цифр, «Закрыть месяц» */
    function monthBlock() {
      const D = rc.data;
      const m = rc.day.slice(0, 7);
      const M = D.closes?.months?.[m];
      if (!M) return '';
      const rec = M.record;
      let state = '';
      let btn = '';
      if (rec) {
        state = `<b class="fin-done">✅ ${trRu('месяц закрыт:')} ${esc(rec.by || '—')}, ${esc(when(rec.at))}</b>`;
        if (D.canManage) btn = `<button type="button" class="btn btn--small" data-fin-cl-month="${m}:0">${trRu('Открыть месяц')}</button>`;
      } else {
        const why = !M.complete ? trRu('месяц ещё идёт') : M.open ? `${trRu('не закрыто дней:')} ${M.open}` : M.changed.length ? `⚠ ${trRu('изменились после закрытия:')} ${M.changed.map(day).join(', ')}` : '';
        if (why) state = `<span class="fin-less">${esc(why)}</span>`;
        if (D.canCheck && !why) btn = `<button type="button" class="btn btn--primary" data-fin-cl-month="${m}:1">🔒 ${esc(trRu('Закрыть {month}', { month: monthName(m) }))}</button>`;
      }
      const t = M.totals;
      const ce = M.cashEnd;
      const cashParts = ce ? [num(ce.cash?.THB) + ' ฿', ...Object.entries(ce.cash || {}).filter(([c, v]) => c !== 'THB' && v).map(([c, v]) => `${num(v)} ${c}`), `${trRu('переводы')} ${num(ce.transfers)} ฿`].join(' · ') : '';
      const tile = (k, v, small = '') => `<div class="fin-total"><span class="fin-total__k">${esc(k)}</span><b>${esc(v)}</b>${small ? `<span class="muted jr-small">${esc(small)}</span>` : ''}</div>`;
      const totals = M.closedDays ? `<div class="fin-totals fin-cl__mt">
        ${tile(trRu('Приход'), baht(t.income))}${tile(trRu('Расход'), baht(t.expense))}${tile(trRu('Прибыль'), baht(t.profit), trRu('считает портал'))}
        ${tile(trRu('Залоги: взяли / вернули'), `${num(t.depositsIn)} / ${num(t.depositsOut)} ฿`, t.withheld ? `${trRu('удержали')} ${num(t.withheld)} ฿` : '')}
        ${ce ? tile(esc(trRu('Касса общая на {day}', { day: day(ce.day) })), baht(ce.total), cashParts) : ''}
        ${ce ? tile(trRu('из них залоги / операционная'), `${num(ce.held)} / ${num(ce.operational)} ฿`) : ''}</div>` : '';
      const old = D.months?.[m]?.check?.done ? `<p class="muted jr-small">${trRu('Старая отметка «месяц сверен»:')} ${esc(D.months[m].check.by || '—')}, ${esc(when(D.months[m].check.at))}</p>` : '';
      return `<div class="fin-month"><span><b>${esc(monthName(m))}:</b> ${trRu('закрыто дней:')} ${M.closedDays} ${trRu('из')} ${M.days}${state ? ` · ${state}` : ''}</span>${btn}</div>${totals}${old}`;
    }

    /** Владельцу и админу: группа бухгалтера, загрузка отчёта вручную, сообщения группы */
    function manageBlock() {
      const D = rc.data;
      const group = D.group ? `<p class="muted jr-small">💰 ${trRu('Отчёты — из группы')} «${esc(D.group)}».</p>`
        : `<p class="warn">${trRu('Группа бухгалтера не выбрана — «Настройки» → «Наблюдатель» → «Группа бухгалтера». Пока можно загружать отчёты вручную.')}</p>`;
      if (!D.canManage) return group;
      const upload = `<label class="btn btn--small"><span>📤 ${trRu('Загрузить отчёт (фото,')} PDF, Excel)</span><input type="file" accept="image/*,.pdf,.xlsx,.csv" data-fin-recon-upload hidden></label>`;
      const msgs = D.messages.length ? `<details class="fin-ai-src"><summary>${trRu('Сообщения группы бухгалтера')} (${D.messages.length})</summary><ul class="fin-list">
        ${D.messages.map((m) => `<li><span class="muted">${esc(when(m.at))} · ${esc(m.author || '—')}</span> <span class="pill">${esc(RECON_MSG[m.status] || m.status)}</span>${m.day ? ` ${trRu('за')} ${esc(day(m.day))}` : ''}
          ${m.text ? `<span class="muted jr-small">${esc(m.text.slice(0, 120))}</span>` : ''}${m.error ? ` <span class="fin-less jr-small">${esc(m.error)}</span>` : ''}
          ${m.status === 'error' || m.status === 'not_report' || m.status === 'ignored' ? `<button type="button" class="link jr-small" data-fin-reparse="${m.id}">${trRu('разобрать заново')}</button>` : ''}</li>`).join('')}</ul></details>` : '';
      return `<div class="fin-rc__manage">${group}${D.parsing ? `<p class="muted">🔁 ${trRu('Разбирается отчётов:')} ${D.parsing}…</p>` : ''}<div class="fin-disc-btns">${upload}</div>${status(rc.msg)}${msgs}</div>`;
    }

    function renderRecon() {
      const D = rc.data;
      const today = bkk(Date.now());
      const modes = RC_MODES.map(([id, label]) => `<button type="button" class="chip" data-fin-rmode="${id}" aria-pressed="${rc.mode === id}">${esc(label)}</button>`).join('');
      const nextOff = rc.mode === 'day' ? (rc.day || today) >= today : (rc.to || today) >= today;
      const nav = rc.mode === 'custom'
        ? `<div class="fin-jbar"><label class="jr-small">${trRu('с')} <input class="search fin-jdate" type="date" value="${esc(rc.cFrom || '')}" max="${esc(today)}" data-fin-rfrom></label>
          <label class="jr-small">${trRu('по')} <input class="search fin-jdate" type="date" value="${esc(rc.cTo || '')}" max="${esc(today)}" data-fin-rto></label></div>`
        : `<div class="fin-jbar"><button type="button" class="btn btn--small" data-fin-rstep="-1" aria-label="${trRu('Назад')}">←</button>
          <input class="search fin-jdate" type="date" value="${esc(rc.day || today)}" max="${esc(today)}" data-fin-rdate aria-label="${trRu('День')}">
          <button type="button" class="btn btn--small" data-fin-rstep="1" aria-label="${trRu('Вперёд')}"${nextOff ? ' disabled' : ''}>→</button></div>`;
      const head = `<div class="fin-rc__top"><h2 class="fin-rc__title">${trRu('Сверка с бухгалтером')}</h2><div class="chips" role="group" aria-label="${trRu('Период')}">${modes}</div>${nav}</div>`;
      if (!D) return `<section class="card fin-sec fin-rc" id="fin-recon">${head}<p class="muted">${rc.loading ? trRu('Загружаем…') : trRu('Не удалось загрузить сверку. Обновите страницу.')}</p></section>`;
      const j = rc.j && rc.j.day === rc.day ? rc.j : null;
      const opt = (key, val, label) => `<button type="button" class="chip" data-fin-ropt="${key}:${val}" aria-pressed="${String(rc[key]) === String(val)}">${esc(label)}</button>`;
      const legend = `<p class="fin-legend jr-small"><span>🟣 ${trRu('Отчёт бухгалтера за день')}</span><span>🟢 ${trRu('Рабочая группа и портал')}</span><span>🟠 ${trRu('Что бухгалтер сама внесла в портал')}</span></p>`;
      let body;
      if (!j) body = `<p class="muted">${rc.loading ? trRu('Загружаем…') : trRu('Нет данных.')}</p>`;
      else {
        const feed = j.feed.filter((x) => !rc.onlyBad || J_BAD.has(x.status));
        body = `${reportInfo(j)}
          <div class="fin-jbar"><div class="chips">${opt('view', 'pairs', trRu('Парами'))}${opt('view', 'feed', trRu('Лентой'))}</div>
            <div class="chips">${opt('onlyBad', false, trRu('Все строки'))}${opt('onlyBad', true, trRu('Только расхождения'))}</div></div>
          ${rc.view === 'feed' ? (feed.length ? `<ul class="fin-ops">${feed.map(jItem).join('')}</ul>` : ('<p class="muted">' + trRu('Ничего не найдено.') + '</p>')) : pairsTable(j)}
          ${accBlock(j)}`;
      }
      return `<section class="card fin-sec fin-rc${rc.loading ? ' fin--loading' : ''}" id="fin-recon">${head}
        ${renderStrip()}
        ${renderTotals()}
        ${renderWays()}
        <h3 class="fin-rc__h">${esc(day(rc.day))} — ${trRu('по машинам и статьям')}</h3>
        ${legend}${body}
        ${closeBlock()}
        ${monthBlock()}
        ${manageBlock()}
      </section>`;
    }

    async function uploadReport(file) {
      if (!file) return;
      if (file.size > 15 * 1024 * 1024) { rc.msg = { kind: 'error', text: trRu('Файл больше 15 МБ.') }; ctx.rerender(); return; }
      rc.msg = { kind: 'ok', text: trRu('Загружаем отчёт…') };
      ctx.rerender();
      try {
        const dataUrl = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result);
          r.onerror = reject;
          r.readAsDataURL(file);
        });
        await send('/finance/recon/upload', JSON.stringify({ file: dataUrl, name: file.name }), 'application/json');
        rc.msg = { kind: 'ok', text: trRu('✓ Отчёт загружен — ИИ разбирает его (до минуты), сверка обновится сама.') };
        ctx.rerender();
        setTimeout(loadRecon, 15000);
        setTimeout(loadRecon, 45000);
      } catch (err) {
        rc.msg = { kind: 'error', text: ERRORS[err.code] || trRu('Не удалось загрузить отчёт.') };
        ctx.rerender();
      }
    }

    /* -------------------------------------------- Деньги в отчётах группы */

    function renderOperations(d) {
      if (!d.operations.length) return '';
      const list = st.opsAll ? d.operations : d.operations.slice(0, 30);
      const items = list.map((o) => {
        const parts = [];
        if (o.revenue) parts.push(`${trRu('начислено')} ${baht(o.revenue)}`);
        if (o.moneyIn) {
          let how = '';
          if (o.cash) how = trRu(' · наличные');
          else if (o.transfer) how = trRu(' · перевод');
          parts.push(`${trRu('получено')} ${baht(o.moneyIn)}${how}`);
        }
        // «Прочее» с пометкой бухгалтера: продажа техники или свои деньги — в выручку не идёт
        if (o.nature) parts.push(o.nature === 'sale' ? `${trRu('продажа техники')}${o.salePlate ? ` #${o.salePlate}` : ''} — ${trRu('не выручка')}` : `${trRu('свои деньги со счёта')} — ${trRu('не выручка')}`);
        // Предоплата стала выручкой: деньги пришли раньше
        if (o.early) parts.push(trRu(o.early === 'kept' ? 'предоплата отменённой брони осталась у нас, деньги пришли раньше' : 'предоплата брони вошла в аренду, деньги пришли раньше'));
        if (o.deposit) parts.push(`${trRu('залог')} ${baht(o.deposit)}`);
        if (o.moneyOut) parts.push(`${trRu('возвращено')} ${baht(o.moneyOut)}`);
        // Отчёт о возврате, а залог записала бухгалтер: сумма — в её записи
        if (o.twin?.part === 'returned') parts.push(`${trRu('возврат залога')} ${baht(o.twin.thb)} — ${trRu('посчитан по записи бухгалтера')}`);
        // Выдача, бронь или продление в портале, деньги которых внесла и бухгалтер: суммы — в её записях
        else if (o.twin?.part === 'issue') parts.push(`${trRu(TWIN_OP[o.twin.op] || TWIN_OP.issue)} ${baht(o.twin.own)} — ${trRu('посчитано по записям бухгалтера')}`);
        // Запись портала, которая подтверждает отчёт группы: деньги посчитаны по отчёту
        else if (o.twin && !parts.length) parts.push(`${baht(o.twin.thb)} — ${trRu('подтверждает отчёт группы')} (${twinPart(o.twin.part)})`);
        else if (o.twin) parts.push(trRu('подтверждает отчёт группы'));
        // «За что» и «Что произошло» из «＋ Операции»
        if (o.note) parts.push(`«${o.note}»`);
        const ok = o.confirmed?.length ? o.confirmed : null;
        const okSum = ok ? ok.reduce((x, c) => x + (Number(c.thb) || 0), 0) : 0;
        const okLine = ok ? `<div class="fin-op__ok">✓ ${trRu('подтверждено:')} ${ok.map((c) => `${esc(c.by || '—')} ${esc(baht(c.thb))} ${c.method === 'cash' ? trRu('наличными') : trRu('переводом')}${c.note ? ` «${esc(c.note)}»` : ''}`).join(', ')}${
          o.moneyIn > 0 && okSum < o.moneyIn - 1 ? ` · <b>${trRu('подтверждено')} ${esc(baht(okSum))} ${trRu('из')} ${esc(baht(o.moneyIn))}</b>` : ''}</div>` : '';
        return `<li>
          <div><span class="jr-kind jr-kind--task">${esc(KIND[o.kind] || o.kind)}</span>${String(o.id).startsWith('pm') ? (' <span class="pill">＋ ' + trRu('Операция') + '</span>') : ''} <span class="muted">${esc(when(o.ts))} · ${esc(o.author)}</span> ${plates(o.plates)}</div>
          <div class="fin-op__money">${esc(parts.join(' · '))}${o.receiver ? ` <span class="muted">— ${trRu('принял(а)')} ${esc(o.receiver)}</span>` : ''}</div>${okLine}
          ${String(o.id).startsWith('pm') ? (st.receipts?.canDelete ? `<button type="button" class="link jr-small fin-less" data-fin-moneydel="${esc(o.id)}">${trRu('удалить ошибочную запись')}</button>` : '') : journalLink(o.plates[0], trRu('Открыть в журнале'))}
        </li>`;
      }).join('');
      return `<section class="card fin-sec"><h3>${trRu('Деньги в отчётах группы и из «＋ Операция»')}</h3>
        <ul class="fin-ops">${items}</ul>${showAll('opsAll', d.operations.length, 30)}</section>`;
    }

    /** Деньги записаны в портале и ещё раз отчётом в группе — проверить и лишнее отметить в журнале */
    // Часть отчёта группы, которую подтверждает запись портала
    const TWIN_PART = {
      rent: 'аренда', deposit: 'залог', revenue: 'выручка', in: 'весь приход', prepaid: 'предоплата', booking_received: 'предоплата',
      extras: 'допы', total: 'весь отчёт', net: 'отчёт без залога', received: 'получено', other: 'прочее', rent_delivery: 'аренда с доставкой',
      extension: 'продление', extra_received: 'доплата', delivery: 'доставка', pickup_fee: 'забор', helmet_fee: 'шлемы', box: 'бокс',
      child_seat: 'детское кресло', overtime: 'переработка', fuel_fee: 'бензин', returned: 'возврат залога'
    };
    // Операция сотрудника в портале, деньги которой внесла и бухгалтер (part 'issue')
    const TWIN_OP = { issue: 'выдача в портале', booking: 'бронь в портале', extension: 'продление в портале' };
    const TWIN_BY = { issue: 'выдачу оформил(а):', booking: 'бронь оформил(а):', extension: 'продление оформил(а):' };
    const TWIN_SRC = { rule: 'само', analyst: 'Аналитик', human: 'вручную' };
    const twinPart = (p) => trRu(TWIN_PART[p] || 'часть отчёта');
    const twinBtn = (action, x, label, ghost) => `<button type="button" class="btn btn--small${ghost ? ' btn--ghost' : ''}" data-fin-twin="${action}"
      data-p="${esc(x.portalId)}" data-g="${esc(x.groupId)}" data-part="${esc(x.part || 'in')}">${trRu(label)}</button>`;

    /** Пары «портал + отчёт группы»: под вопросом (кнопки) и склеенные (посчитаны один раз) */
    function renderDuplicates(d) {
      const list = d.duplicates || [];
      const glued = d.glued || [];
      const can = Boolean(d.canTwins);
      const msg = st.twinMsg ? `<div class="fin-twin__msg">${esc(st.twinMsg.text)}${st.twinMsg.undo && can
        ? ` <button type="button" class="link" data-fin-twin="clear" data-p="${esc(st.twinMsg.undo.p)}" data-g="${esc(st.twinMsg.undo.g)}">↩ ${trRu('Отменить')}</button>` : ''}</div>` : '';
      let html = '';
      if (list.length) {
        html += `<div class="fin-warn fin-dup" data-fin-dup>⚠️ <b>${trRu('Возможно, деньги записаны дважды')}</b> — ${trRu('в портале и ещё раз отчётом в группе (та же машина и сумма):')}
          <ul>${list.map((x) => `<li><span class="plate">#${esc(x.plate)}</span> ${esc(baht(x.thb))} (${esc(twinPart(x.part))}) · ${trRu('в портале:')} ${esc(x.portalBy || '—')}, ${esc(when(x.portalAt))} · ${trRu('в группе:')} ${esc(x.author || '—')}, ${esc(when(x.at))}
            ${can ? `<span class="fin-twin__btns">${twinBtn('same', x, 'Одни и те же деньги')} ${twinBtn('apart', x, 'Это разные деньги', true)}</span>` : ''}</li>`).join('')}</ul>
          <span class="muted jr-small">${can
    ? trRu('«Одни и те же деньги» — портал посчитает их один раз, по отчёту группы. «Это разные деньги» — пара больше не показывается.')
    : trRu('Решает владелец, админ или бухгалтер.')}</span>${msg}</div>`;
      }
      if (glued.length) {
        const more = d.gluedCount > glued.length ? ` <span class="muted">(${trRu('показаны последние')} ${glued.length})</span>` : '';
        html += `<details class="fin-glued"${st.gluedOpen ? ' open' : ''} data-fin-glued><summary>✓ <b>${trRu('Склеено:')} ${d.gluedCount}</b> · ${esc(baht(d.gluedSum))} —
          ${trRu('одни и те же деньги в записи бухгалтера и в отчёте группы, посчитаны один раз')}</summary>
          <ul>${glued.map((x) => `<li><span class="plate">#${esc(x.plate)}</span> ${esc(baht(x.thb))} (${esc(x.op ? trRu(TWIN_OP[x.op] || TWIN_OP.issue) : twinPart(x.part))}${x.partThb && Math.abs(x.partThb - x.thb) > 1 ? ` ${esc(baht(x.partThb))}` : ''})
            · ${trRu('в портале:')} ${esc(x.portalBy || '—')}, ${esc(when(x.portalAt))} · ${x.viaPortal ? trRu(TWIN_BY[x.op] || 'возврат оформил(а):') : trRu('в группе:')} ${esc(x.author || '—')}, ${esc(when(x.at))}
            <span class="pill">${esc(trRu(TWIN_SRC[x.src] || x.src))}</span>${x.approx ? ` <span class="pill">${trRu('≈ сумма отличается')}</span>` : ''}${x.note ? ` · «${esc(x.note)}»` : ''}
            ${can ? ` ${twinBtn('apart', x, 'Это разные деньги', true)}` : ''}</li>`).join('')}</ul>${more}${list.length ? '' : msg}</details>`;
      } else if (!list.length && msg) html += msg;
      return html + renderReplaced(d.replaced || [], can);
    }

    // Статья заменённой записи
    const REPL_CAT = { rent: 'аренда', extension: 'продление', delivery: 'доставка', wash: 'мойка', fuel: 'бензин', deposit: 'залог' };
    /** Бухгалтер внёс сумму заново, старую строку убрал из Daily Report — старая запись «заменена», в суммах её нет */
    function renderReplaced(list, can) {
      const msg = st.replMsg ? `<div class="fin-twin__msg">${esc(st.replMsg)}</div>` : '';
      if (!list.length) return msg;
      const cat = (x, what) => [x.expense ? trRu('расход') : '', REPL_CAT[what] || !x.expense ? trRu(REPL_CAT[what] || 'прочее') : x.dup ? trRu('прочее') : ''].filter(Boolean).join(', ');
      return `<details class="fin-glued" open><summary>↺ <b>${trRu('Заменено:')} ${list.length}</b> · ${esc(baht(list.reduce((x, r) => x + r.thb, 0)))} —
          ${trRu(list.every((x) => x.dup) ? 'записано дважды, вторая запись не считается' : 'бухгалтер внёс сумму заново, старая запись не считается')}</summary>
        <ul>${list.map((x) => `<li><span class="plate">#${esc(x.plate || '—')}</span> <s>${esc(baht(x.thb))}</s> ${x.dup
          ? `(${esc(cat(x, x.what))}) = ${esc(baht(x.next.thb))} (${esc(cat(x, x.next.what))})` : `→ ${esc(baht(x.next.thb))} (${esc(cat(x, x.what))})`}
          · ${esc(x.by || '—')}, ${esc(when(x.dup ? x.next.at : x.at))} → ${esc(when(x.dup ? x.at : x.next.at))} <span class="pill">${trRu(x.dup ? 'дубль' : 'заменена')}</span>
          ${can ? ` <button type="button" class="link" data-fin-repl="${esc(x.ref)}">↩ ${trRu('Отменить')}</button>` : ''}</li>`).join('')}</ul>${msg}</details>`;
    }

    /** «↩ Отменить» у заменённой записи: она снова считается, Аналитик её больше не трогает */
    async function replacedBack(btn) {
      btn.disabled = true;
      try {
        await send('/finance/replaced', JSON.stringify({ ref: btn.dataset.finRepl }), 'application/json');
        st.replMsg = trRu('Запись снова считается.');
      } catch (err) {
        st.replMsg = `${trRu('Не получилось сохранить')}${err?.code ? ` (${err.code})` : ''}`;
      }
      load();
    }

    /** Решение по паре: одни и те же / разные / отменить */
    async function twinDecide(btn) {
      const action = btn.dataset.finTwin;
      const p = btn.dataset.p;
      const g = btn.dataset.g;
      btn.disabled = true;
      try {
        await send('/finance/twins', JSON.stringify({ action, portalId: p, groupId: g, part: btn.dataset.part }), 'application/json');
        const text = { same: trRu('Сохранено: одни и те же деньги, посчитаны один раз.'), apart: trRu('Сохранено: это разные деньги.'), clear: trRu('Решение отменено.') }[action];
        st.twinMsg = { text, undo: action === 'clear' ? null : { p, g } };
      } catch (err) {
        st.twinMsg = { text: `${trRu('Не получилось сохранить')}${err?.code ? ` (${err.code})` : ''}` };
      }
      load();
    }

    /** Набранное в «Закрытии дня» не теряется, когда экран обновляется сам; курсор — на месте */
    function keepDraft() {
      syncClose();
      const el = document.activeElement;
      if (!el || !el.matches?.('[data-fin-cl-own], [data-fin-cl-owner], [data-fin-cl-comment]')) return;
      const sel = el.dataset.finClOwn ? `[data-fin-cl-own="${el.dataset.finClOwn}"]` : el.dataset.finClOwner ? `[data-fin-cl-owner="${el.dataset.finClOwner}"]` : '[data-fin-cl-comment]';
      const pos = el.selectionStart;
      requestAnimationFrame(() => {
        const box = document.querySelector(sel);
        if (!box) return;
        box.focus();
        try { box.setSelectionRange(pos, pos); } catch { /* не текстовое поле */ }
      });
    }

    function render() {
      keepDraft();
      daily?.keepFocus();
      const presets = PRESETS.map(([id, label]) => `<button type="button" class="chip" data-fin-preset="${id}" aria-pressed="${st.preset === id}">${esc(label)}</button>`).join('');
      const d = st.data;
      // Сверху — всегда: 4 цифры, валюта в кассе, сверка с бухгалтером (у неё свой период)
      // 🎯 Цель — 0: неуверенность данных и «не нашли оплату» — владелец, админ и бухгалтер (решение 14.12)
      const unc = ctx.unc && ctx.seesUnc?.() ? ctx.unc.render('finance') : '';
      const top = `${daily ? daily.render() : ''}${renderAgentPay()}${renderNow()}${bal ? bal.render() : ''}${acc ? acc.render() : ''}${inv ? inv.render() : ''}${unc}${renderVault()}${d ? renderDuplicates(d) : ''}${renderRecon()}
        <h2 class="fin-rest__title">${trRu('Разделы за период')}</h2><div class="chips">${presets}</div>`;
      if (st.failed) return `<div class="fin">${top}<div class="empty">${esc(st.failed)}</div></div>`;
      if (!d) return `<div class="fin">${top}<div class="empty">${trRu('Загружаем…')}</div></div>`;
      const rates = Object.entries(d.rates.rates).filter(([c]) => ['USD', 'EUR', 'RUB', 'GBP'].includes(c)).map(([c, v]) => `${c} ${v}`).join(' · ');
      const nav = SECTIONS.filter(([id]) => id !== 'recon').map(([id, label]) => `<button type="button" class="link" data-fin-go="${id}">${esc(label)}</button>`).join('');
      return `
        <div class="fin${st.loading ? ' fin--loading' : ''}">
          ${top}
          <p class="muted jr-small">${esc(day(d.period.from))} — ${esc(day(d.period.to))} (${d.period.days} ${trRu('дн.) · всё в батах: оплаты в валюте – по курсу дня оплаты, деньги у нас сейчас –')} ${d.rates.approximate ? trRu('по примерному курсу') : `${trRu('по курсу на')} ${esc(when(d.rates.at))}`}: ${esc(rates)}</p>
          <nav class="fin-nav" aria-label="${trRu('Разделы')}">${nav}</nav>
          ${rent ? rent.render() : ''}
          ${renderSummary(d)}
          ${renderDiscounts()}
          ${renderCash(d)}
          ${renderAi()}
          ${renderDeposits(d)}
          ${renderDebts(d)}
          ${renderVehicles(d)}
          ${renderSoldVehicles(d)}
          ${renderExpenses(d)}
          ${renderForecast(d)}
          ${renderWsCheck(d)}
          ${renderOperations(d)}
          <p class="muted jr-small fin-foot">${trRu('Суммы — из отчётов в группе, как их написали сотрудники; это не бухгалтерия. Странные цифры проверяйте через «в журнале».')}</p>
        </div>`;
    }

    function onClick(event) {
      const el = event.target;
      if (!el.closest('.fin')) return false;
      if (daily && daily.onClick(event)) return true;
      if (rent && rent.onClick(event)) return true;
      if (bal && bal.onClick(event)) return true;
      if (acc && acc.onClick(event)) return true;
      if (inv && inv.onClick(event)) return true;
      if (ctx.unc && ctx.unc.onClick(event)) return true;
      const preset = el.closest('[data-fin-preset]');
      if (preset) { st.preset = preset.dataset.finPreset; st.upload = null; st.loansMsg = null; st.discMsg = null; loadPeriod(); return true; }
      const go = el.closest('[data-fin-go]');
      if (go) { document.getElementById(`fin-${go.dataset.finGo}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return true; }
      const sort = el.closest('[data-fin-sort]');
      if (sort) { st.sort = sort.dataset.finSort; ctx.rerender(); return true; }
      const all = el.closest('[data-fin-all]');
      if (all) { st[all.dataset.finAll] = true; ctx.rerender(); return true; }
      const twin = el.closest('[data-fin-twin]');
      if (twin) { twinDecide(twin); return true; }
      const repl = el.closest('[data-fin-repl]');
      if (repl) { replacedBack(repl); return true; }
      const gl = el.closest('[data-fin-glued] > summary');
      if (gl) { st.gluedOpen = !gl.parentElement.open; return false; }
      const dec = el.closest('[data-fin-decide]');
      if (dec) { const [id, ok] = dec.dataset.finDecide.split(':'); dec.disabled = true; decide(Number(id), ok === '1'); return true; }
      const rev = el.closest('[data-fin-review]');
      if (rev) { rev.disabled = true; review(Number(rev.dataset.finReview), 'ok'); return true; }
      const chOpen = el.closest('[data-fin-chargeopen]');
      if (chOpen) { const id = Number(chOpen.dataset.finChargeopen); st.chargeOpen = st.chargeOpen === id ? null : id; ctx.rerender(); return true; }
      const ppOk = el.closest('[data-fin-ppok]');
      if (ppOk) { ppOk.disabled = true; prepayReview(Number(ppOk.dataset.finPpok), 'ok'); return true; }
      const ppOpen = el.closest('[data-fin-ppopen]');
      if (ppOpen) { const id = Number(ppOpen.dataset.finPpopen); st.ppOpen = st.ppOpen === id ? null : id; ctx.rerender(); return true; }
      const ppTake = el.closest('[data-fin-pptake]');
      if (ppTake) {
        const box = ppTake.closest('[data-fin-ppform]');
        ppTake.disabled = true;
        prepayReview(Number(ppTake.dataset.finPptake), 'take', box.querySelector('[name="ppThb"]').value, box.querySelector('[name="ppNote"]').value);
        return true;
      }
      const ch = el.closest('[data-fin-charge]');
      if (ch) {
        const box = ch.closest('[data-fin-chargeform]');
        ch.disabled = true;
        review(Number(ch.dataset.finCharge), 'charge', box.querySelector('[name="chargeThb"]').value, box.querySelector('[name="chargeNote"]').value);
        return true;
      }
      const aiIgnore = el.closest('[data-fin-aiignore]');
      if (aiIgnore) {
        const [id, on] = aiIgnore.dataset.finAiignore.split(':');
        aiIgnore.disabled = true;
        send('/finance/ai-log/ignore', JSON.stringify({ id, ignored: on === '1' }), 'application/json').then(load).catch(() => load());
        return true;
      }
      const aiRetry = el.closest('[data-fin-airetry]');
      if (aiRetry) {
        aiRetry.disabled = true;
        send('/finance/ai-log/retry', JSON.stringify({ id: aiRetry.dataset.finAiretry }), 'application/json').then(() => setTimeout(load, 4000)).catch(() => load());
        return true;
      }
      const apOpen = el.closest('[data-fin-apopen]');
      if (apOpen) {
        st.apOpen = Number(apOpen.dataset.finApopen); st.apHow = apOpen.dataset.how; st.apMsg = null; st.apPhoto = null;
        st.apForm = { amount: '', method: 'transfer', note: '' };
        ctx.rerender();
        return true;
      }
      if (el.closest('[data-fin-apcancel]')) { st.apOpen = null; st.apHow = null; st.apPhoto = null; ctx.rerender(); return true; }
      const agOpen = el.closest('[data-fin-agopen]');
      if (agOpen) { st.agOpen = Number(agOpen.dataset.finAgopen); st.agMsg = null; ctx.rerender(); return true; }
      if (el.closest('[data-fin-agcancel]')) { st.agOpen = null; st.agMsg = null; ctx.rerender(); return true; }
      const agDel = el.closest('[data-fin-agdel]');
      if (agDel) {
        if (!window.confirm(trRu('Удалить эту сдачу денег? Если агент оставлял себе комиссию, выплата тоже удалится.'))) return true;
        send('/agent/cash/delete', JSON.stringify({ id: Number(agDel.dataset.finAgdel) }), 'application/json').then(load).catch(() => null);
        return true;
      }
      const moneyDel = el.closest('[data-fin-moneydel]');
      if (moneyDel) {
        if (!window.confirm(trRu('Удалить эту запись о деньгах? Она пропадёт из «Финансов».'))) return true;
        send('/money/delete', JSON.stringify({ id: moneyDel.dataset.finMoneydel }), 'application/json').then(load).catch(() => null);
        return true;
      }
      const expDel = el.closest('[data-fin-expdel]');
      if (expDel) {
        if (!window.confirm(trRu('Удалить этот расход? Он пропадёт из «Финансов» и кабинета инвестора.'))) return true;
        send('/expenses/delete', JSON.stringify({ id: Number(expDel.dataset.finExpdel) }), 'application/json').then(load).catch(() => null);
        return true;
      }
      const rmode = el.closest('[data-fin-rmode]');
      if (rmode) {
        rc.mode = rmode.dataset.finRmode;
        if (rc.mode === 'custom') { rc.cFrom = rc.from; rc.cTo = rc.to; }
        rc.cMsg = null;
        loadRecon();
        return true;
      }
      const rstep = el.closest('[data-fin-rstep]');
      if (rstep) { stepPeriod(Number(rstep.dataset.finRstep)); return true; }
      const rday = el.closest('[data-fin-rday]');
      if (rday) { pickDay(rday.dataset.finRday); return true; }
      const ropt = el.closest('[data-fin-ropt]');
      if (ropt) {
        const [key, val] = ropt.dataset.finRopt.split(':');
        rc[key] = val === 'true' ? true : val === 'false' ? false : val;
        ctx.rerender();
        return true;
      }
      const clPick = el.closest('[data-fin-cl-pick]');
      if (clPick && rc.c) {
        syncClose();
        const d = clDraft(rc.c);
        const [f, src] = clPick.dataset.finClPick.split(':');
        if (!src) delete d.picks[f];
        else {
          if (src === 'm' && !d.own[f]) { const v = clValue(rc.c, d, f); d.own[f] = v === null ? '' : String(Math.round(v * 100) / 100); }
          d.picks[f] = src;
        }
        ctx.rerender();
        if (src === 'm') requestAnimationFrame(() => document.querySelector(`[data-fin-cl-own="${f}"]`)?.focus());
        return true;
      }
      if (el.closest('[data-fin-cl-edit]') && rc.c?.record) {
        const d = clDraft(rc.c);
        fillFromRecord(d, rc.c.record);
        d.edit = true;
        d.comment = '';
        rc.cMsg = null;
        ctx.rerender();
        return true;
      }
      if (el.closest('[data-fin-cl-cancel]') && rc.c) { delete rc.cd[rc.c.day]; rc.cMsg = null; ctx.rerender(); return true; }
      const clSave = el.closest('[data-fin-cl-save]');
      if (clSave) { clSave.disabled = true; saveClose(); return true; }
      const clMonth = el.closest('[data-fin-cl-month]');
      if (clMonth) { const [m, on] = clMonth.dataset.finClMonth.split(':'); saveMonth(m, on === '1'); return true; }
      const reparse = el.closest('[data-fin-reparse]');
      if (reparse) {
        reparse.disabled = true;
        send('/finance/recon/reparse', JSON.stringify({ id: Number(reparse.dataset.finReparse) }), 'application/json')
          .then(() => { rc.msg = { kind: 'ok', text: trRu('🔁 Разбираем заново — сверка обновится через минуту.') }; ctx.rerender(); setTimeout(loadRecon, 20000); })
          .catch(() => loadRecon());
        return true;
      }
      const notReport = el.closest('[data-fin-notreport]');
      if (notReport) {
        if (!window.confirm(trRu('Это не отчёт кассы? Он не будет участвовать в сверке.'))) return true;
        send('/finance/recon/ignore', JSON.stringify({ id: Number(notReport.dataset.finNotreport), ignored: true }), 'application/json').then(loadRecon).catch(() => loadRecon());
        return true;
      }
      const contract = el.closest('[data-fin-contract]');
      if (contract) { ctx.openContract(Number(contract.dataset.finContract)); return true; }
      if (el.closest('[data-fin-loans-open]')) { st.loansOpen = true; st.loansMsg = null; ctx.rerender(); return true; }
      if (el.closest('[data-fin-loans-cancel]')) { st.loansOpen = false; ctx.rerender(); return true; }
      return false;
    }

    function onChange(event) {
      if (daily && daily.onChange(event)) return true;
      if (rent && rent.onChange(event)) return true;
      if (acc && acc.onChange(event)) return true;
      // Выплата агенту: фото чека — сжатое JPEG; поля формы — в черновик (переживут перерисовку)
      const apPhoto = event.target.closest?.('[data-fin-apphoto]');
      if (apPhoto) {
        const file = apPhoto.files?.[0];
        if (file) {
          photoData(file).then((data) => { st.apPhoto = data; st.apMsg = null; }).catch(() => { st.apMsg = { kind: 'error', text: trRu('Не получилось прочитать фото.') }; })
            .finally(() => ctx.rerender());
        }
        return true;
      }
      const apField = event.target.closest?.('[data-fin-ap]');
      if (apField && event.target.name) { st.apForm[event.target.name] = event.target.value; return true; }
      const rdate = event.target.closest?.('[data-fin-rdate]');
      if (rdate) { pickDay(rdate.value); return true; }
      const rfrom = event.target.closest?.('[data-fin-rfrom], [data-fin-rto]');
      if (rfrom) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(rfrom.value)) return true;
        if (rfrom.matches('[data-fin-rfrom]')) rc.cFrom = rfrom.value; else rc.cTo = rfrom.value;
        if (rc.cFrom && rc.cTo && rc.cFrom > rc.cTo) [rc.cFrom, rc.cTo] = [rc.cTo, rc.cFrom];
        loadRecon();
        return true;
      }
      // Своя сумма и деньги владельца: пересчитать итог, проверку кассы и прибыль
      if (event.target.closest?.('[data-fin-cl-own], [data-fin-cl-owner]')) { syncClose(); ctx.rerender(); return true; }
      if (event.target.closest?.('[data-fin-cl-comment]')) { syncClose(); return true; }
      const report = event.target.closest?.('[data-fin-recon-upload]');
      if (report) { uploadReport(report.files?.[0]); report.value = ''; return true; }
      const input = event.target.closest?.('[data-fin-cashbook]');
      if (!input) return false;
      uploadCashbook(input.files?.[0]);
      input.value = '';
      return true;
    }

    function onSubmit(event) {
      if (rent && rent.onSubmit(event)) return true;
      if (bal && bal.onSubmit(event)) return true;
      if (acc && acc.onSubmit(event)) return true;
      if (inv && inv.onSubmit(event)) return true;
      const apf = event.target.closest?.('[data-fin-ap]');
      if (apf) { event.preventDefault(); if (!st.apBusy) saveAgentPay(apf); return true; }
      const ag = event.target.closest?.('[data-fin-agcash]');
      if (ag) { event.preventDefault(); saveAgentCash(ag); return true; }
      const form = event.target.closest?.('[data-fin-loans]');
      if (!form) return false;
      event.preventDefault();
      saveLoans(form.elements.loans.value);
      return true;
    }

    const onInput = (event) => Boolean((daily && daily.onInput(event)) || (acc && acc.onInput(event)));

    return { load, tick, render, onClick, onChange, onSubmit, onInput, showInvestor: (id) => inv?.show(id) };
  }

  window.STAFF_FINANCE = { create };
})();
