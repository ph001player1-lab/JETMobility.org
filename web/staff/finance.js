/*
 * Вкладка «Финансы» — только просмотр и только на русском (так решил владелец).
 * Данные: отчёты рабочей группы WhatsApp (журнал) и — для расходов и сверки —
 * загруженная «Касса» из WS. Суммы в батах, другие валюты — по курсу дня.
 * Блоки по порядку: сводка, касса, залоги, долги клиентов, машины, расходы,
 * прогноз, сверка с WS, деньги в отчётах. Скидки — из договоров («Документы»):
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
  const SECTIONS = [['recon', trRu('Сверка с бухгалтером')], ['journal', trRu('Журнал денег')], ['sum', trRu('Сводка')], ['disc', trRu('Скидки')], ['cash', trRu('Касса')], ['ai', trRu('ИИ-касса')], ['dep', trRu('Залоги')], ['debt', trRu('Долги')], ['cars', trRu('Машины')], ['exp', trRu('Расходы')], ['fc', trRu('Прогноз')], ['ws', trRu('Сверка')]];
  const ERRORS = {
    not_cashbook: trRu('Это не выгрузка «Касса» из WS: нужен файл .xlsx с колонками «Дата», «Назначение платежа», «Приход», «Расход».'),
    admin_only: trRu('Это может только админ.'),
    owner_or_admin_only: trRu('Одобрить скидку может только владелец или админ.'),
    already_decided: trRu('По этой скидке уже решили.'),
    body_too_large: trRu('Файл слишком большой (больше 20 МБ).'),
    bad_file: trRu('Нужно фото (JPG, PNG), PDF или таблица Excel (.xlsx) отчёта.'),
    owner_only: trRu('Это может только владелец или админ.')
  };
  // Сверка с отчётом бухгалтера: статьи и что значит статус машины
  const RECON_KEYS = { revenue: trRu('Выручка (аренда и услуги)'), prepaid: trRu('Предоплаты броней'), depositsIn: trRu('Залоги — взяли'), depositsOut: trRu('Залоги — вернули'), expenses: trRu('Расходы') };
  const RECON_CAR = {
    ok: [trRu('✓ сходится'), 'fin-ok'], diff: [trRu('⚠ суммы разные'), 'fin-less'], not_in_portal: [trRu('⛔ нет в портале'), 'fin-less'],
    not_in_report: [trRu('⛔ нет у бухгалтера'), 'fin-less'], other_day: [trRu('↔ соседним днём'), 'fin-ok'], plate_typo: [trRu('≈ опечатка в номере?'), 'fin-less']
  };
  // Журнал денег: метка строки (есть в обоих чатах, только в одном…)
  const J_STATUS = {
    ok: [trRu('✓ есть в обоих'), 'fin-ok'], diff: [trRu('≠ суммы разные'), 'fin-less'], only_group: [trRu('⚠ только в группе'), 'fin-less'], only_acc: [trRu('⚠ только у бухгалтера'), 'fin-less'],
    other_day: [trRu('↔ соседним днём'), 'fin-ok'], typo: [trRu('≈ опечатка в номере?'), 'fin-less'], info: [trRu('ℹ не выручка'), 'fin-ok'], no_report: [trRu('отчёта бухгалтера нет'), 'fin-ok']
  };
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
      disc: null, discAll: false, discMsg: null, receipts: null, receiptsAll: false, ai: null, aiAll: false, aiPortalAll: false,
      recon: null, reconMsg: null, reconOpen: new Set(),
      now: null, journal: null, jDay: null, jMode: 'feed', jOnlyBad: false, jType: 'all', jLoading: false
    };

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

    async function load() {
      const [from, to] = range(st.preset);
      st.loading = true;
      ctx.rerender();
      try {
        const [data, disc, receipts, ai, recon] = await Promise.all([api(`/finance?from=${from}&to=${to}`), api(`/discounts?from=${from}&to=${to}`).catch(() => null),
          api(`/expenses?from=${from}&to=${to}`).catch(() => null), api(`/finance/ai-log?from=${from}&to=${to}`).catch(() => null),
          api(`/finance/recon?from=${from}&to=${to}`).catch(() => null)]);
        st.data = data;
        st.recon = recon;
        // Журнал денег: по умолчанию — последний день с отчётом бухгалтера (иначе вчера)
        if (!st.jDay) st.jDay = recon?.days?.find((x) => x.report)?.day || bkk(Date.now() - DAY_MS);
        api('/finance/now').then((x) => { st.now = x; ctx.rerender(); }).catch(() => null);
        loadJournal();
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
      if (!response.ok) throw Object.assign(new Error(r.error), { code: r.error });
      return r;
    }

    async function uploadCashbook(file) {
      if (!file) return;
      st.upload = { kind: 'busy', text: trRu('Загружаем кассу…') };
      ctx.rerender();
      try {
        const r = await send('/finance/cashbook', file, 'application/octet-stream');
        await load();
        st.upload = { kind: 'ok', text: `✓ ${trRu('Загружено строк:')} ${num(r.rows)} (${day(r.from)} — ${day(r.to)})${r.replaced ? `, ${trRu('заменено прежних:')} ${num(r.replaced)}` : ''}.` };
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
        st.loansMsg = { kind: 'ok', text: `✓ ${trRu('Сохранено машин с кредитом:')} ${Object.keys(r.loans).length}.` };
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

    const DISC_STATUS = { pending: trRu('⏳ ждёт одобрения'), approved: trRu('дана'), rejected: trRu('отклонена') };
    const discKind = (x) => (x.kind === 'percent' ? `${x.value}%` : x.kind === 'amount' ? `−${baht(x.value)}` : `${trRu('своя цена')} ${baht(x.value)}`);
    const contractLink = (x) => (ctx.openContract ? `<button type="button" class="link" data-fin-contract="${x.docId}">${esc(x.number || trRu('договор'))}</button>` : esc(x.number || ''));

    function renderDiscounts() {
      const d = st.disc;
      if (!d) return '';
      const pending = d.pending.length ? `<div class="fin-disc-wait"><h4>⏳ ${trRu('Ждут одобрения')} (${d.pending.length})</h4><ul class="fin-ops">${d.pending.map((x) => `<li>
          <div><b>−${esc(x.percent)}%</b> (${esc(discKind(x))}) · ${contractLink(x)} · ${esc(x.client || '—')} ${x.plate ? `<span class="plate">#${esc(x.plate)}</span>` : ''}</div>
          <div class="fin-op__money">${esc(baht(x.base))} → ${esc(baht(x.final))} · ${trRu('причина:')} ${esc(x.reason)}${x.comment ? ` — «${esc(x.comment)}»` : ''}</div>
          <div class="muted jr-small">${trRu('запросил(а)')} ${esc(x.by || '—')} · ${esc(when(x.at))}</div>
          ${d.canApprove ? `<div class="fin-disc-btns"><button type="button" class="btn btn--small btn--primary" data-fin-decide="${x.id}:1">✅ ${trRu('Одобрить')}</button> <button type="button" class="btn btn--small" data-fin-decide="${x.id}:0">❌ ${trRu('Отклонить')}</button></div>` : ''}
        </li>`).join('')}</ul></div>` : '';
      const t = d.totals;
      const tiles = `<div class="stats fin-tiles">
        ${tile(trRu('Сделок со скидкой'), num(t.count), trRu('одобренные и выданные без одобрения'))}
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
          <td data-label="${trRu('Решение')}">${esc(DISC_STATUS[x.status] || x.status)}${x.decidedBy ? `<div class="muted jr-small">${esc(x.decidedBy)}${x.decidedVia ? ` · ${esc({ portal: trRu('портал'), telegram: 'Telegram', whatsapp: 'WhatsApp' }[x.decidedVia] || x.decidedVia)}` : ''}</div>` : ''}</td>
        </tr>`).join('')}</tbody></table></div>${showAll('discAll', d.list.length, 20)}` : ('<p class="muted">' + trRu('За этот период скидок не было.') + '</p>');
      return section('disc', trRu('Скидки'), `${status(st.discMsg)}${pending}${tiles}${groupTable(trRu('По причинам'), trRu('Причина'), d.byReason)}${groupTable(trRu('Кто давал'), trRu('Сотрудник'), d.byStaff)}${deals}`,
        `${trRu('Скидки из договоров («Документы»). Больше')} ${esc(d.settings.approvePct)}% — ${trRu('только с одобрения владельца или админа.')}`);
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
          ${tile(trRu('Прибыль'), p.result === null ? '—' : baht(p.result), p.result === null ? '' : trRu('выручка минус расходы'), profitTone)}
          ${tile(trRu('Получено денег'), baht(s.moneyIn), `${trRu('с залогами · наличные')} ${baht(s.inCash)} · ${trRu('переводы')} ${baht(s.inTransfer)}`)}
        </div>`;
      const note = partial ? `<p class="muted jr-small">${trRu('Отчёты группы есть с')} ${esc(day(d.dataFrom))} — ${trRu('прибыль считаем с этой даты')} (${esc(day(p.from))} — ${esc(dayEnd(p.to))}).</p>` : '';
      const rows = [
        [trRu('Оплата за аренду'), s.rent, trRu('аренда и продления в отчётах о выдаче, продлении, оплате')],
        [trRu('Оплата за доп. услуги'), s.extras, trRu('доставка, шлемы, детское кресло, бокс, топливо, переработка')],
        [trRu('Предоплата за заявку/бронь'), s.prepaid, trRu('«Booking received» в бронях — войдёт в аренду при выдаче')],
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
      return section('cash', trRu('Касса: наличные у сотрудников'), table + handoverNote + office + where,
        trRu('Кто сколько принял наличными и сколько сдал. Остаток «на руках» — самое частое место потерь.'));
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

    function renderDebts(d) {
      const debts = d.debts;
      const list = (st.debtsAll ? debts.list : debts.list.slice(0, 10)).map((x) => `
        <li><b>${esc(baht(x.amount))}</b> · ${plates(x.plates)} · ${esc(KIND[x.kind] || x.kind)} ${esc(day(x.ts))} · ${esc(x.author)}
          <div class="jr-small">${x.overdue ? `<b class="fin-less">${trRu('просрочено')} ${x.late} ${trRu('дн.')}</b> (${trRu('срок')} ${esc(day(x.due))})` : `${trRu('срок')} ${esc(day(x.due))}`}${x.note ? ` · «${esc(x.note)}»` : ''}${journalLink(x.plates[0])}</div></li>`).join('');
      return section('debt', trRu('Долги клиентов'), `
        <div class="stats fin-tiles stats--3">
          ${tile(trRu('Просрочено'), baht(debts.overdueSum), `${trRu('оплат:')} ${debts.overdueCount}`, debts.overdueSum ? 'held' : '')}
          ${tile(trRu('Ожидается'), baht(debts.upcomingSum), `${trRu('оплат:')} ${debts.upcomingCount}`)}
          ${tile(trRu('Всего должны'), baht(debts.overdueSum + debts.upcomingSum))}
        </div>
        ${debts.list.length ? `<ul class="fin-list">${list}</ul>${showAll('debtsAll', debts.list.length, 10)}` : ('<p class="muted">' + trRu('Долгов нет.') + '</p>')}`,
      trRu('На сегодня, за последние 90 дней: «Left amount» и «To collect» в выдаче, продлении и оплате, после которых по этой машине не было отчёта с полученными деньгами.'));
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
      const count = Object.keys(d.loans || {}).length;
      if (!st.loansOpen) return `<button type="button" class="btn btn--small" data-fin-loans-open>💳 ${trRu('Платежи по кредитам')}${count ? ` (${count})` : ''}</button>${status(st.loansMsg)}`;
      const text = Object.entries(d.loans || {}).map(([plate, sum]) => `${plate} ${sum}`).join('\n');
      return `
        <form class="fin-loans" data-fin-loans>
          <label class="field"><span>${trRu('Платёж по кредиту в месяц: госномер и сумма в батах, по строке')}</span>
            <textarea name="loans" class="search" rows="6" placeholder="5257 12000&#10;7836 9500">${esc(text)}</textarea></label>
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
        : trRu('Загрузите выгрузку «Касса» из WS (Отчёты → Касса → Excel). Портал сравнит её с отчётами группы и покажет расхождения. Повторная загрузка заменяет данные за тот же период.');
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
        : a.blocked === 'ai_limit' ? trRu('Месячный лимит ИИ исчерпан — сообщения ждут в очереди. Поднять лимит: «Настройки» → «Модель ИИ».') : '';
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
      const list = st.aiAll ? a.entries : a.entries.slice(0, 30);
      const items = list.map((e) => {
        const pills = [STATUS[e.status] ? `<span class="pill">${esc(STATUS[e.status])}</span>` : '', e.status === 'done' && e.relevant === false ? ('<span class="pill">' + trRu('не про деньги') + '</span>') : '',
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
      const intro = trRu('ИИ читает в рабочей группе сообщения про деньги — сдачу кассы, закрытие дня, расходы, залоги, оплаты, выплаты — и записывает каждое как движение «откуда → куда». ')
        + trRu('Деньги из «＋ Операция» добавляются как есть. Из этого считаются остатки сейфов и наличные у сотрудников — отдельно операционные и залоги (у сотрудника в кармане может быть и то, и другое). «Всего» — сейф офиса плюс деньги на руках. Это тест: в общие цифры «Финансов» пока не входит — копим данные несколько дней.');
      return section('ai', trRu('ИИ-касса — сообщения группы про деньги (тест)'), `
        ${blocked ? `<p class="md-status is-error" role="status">${esc(blocked)}</p>` : ''}
        ${tiles}
        <h4>${trRu('Наличные у сотрудников')}</h4>${people}
        ${checks}
        <h4>${trRu('Журнал за период')}</h4>
        <p class="muted jr-small">${trRu('Разобрано')} ${c('done')} · ${trRu('в очереди')} ${c('queued')}${c('error') ? ` · ${trRu('не разобрано')} ${c('error')}` : ''} · ${trRu('не учитывается')} ${c('ignored')} · ${trRu('расход на ИИ')} ${usd.toFixed(2)} $ — ${trRu('с')} ${esc(when(a.since))}</p>
        <ul class="fin-ops">${items || ('<li class="muted">' + trRu('За период сообщений про деньги нет.') + '</li>')}</ul>${showAll('aiAll', a.entries.length, 30)}
        ${a.portal.length ? `<h4>${trRu('Из «＋ Операция» (без ИИ)')}</h4><ul class="fin-ops">${portalItems}</ul>${showAll('aiPortalAll', a.portal.length, 10)}` : ''}`, intro);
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
      return `<div class="stats fin-tiles fin-now">
        ${tile(trRu('💰 Операционная касса'), baht(f.cashToday), ai ? `${trRu('в сейфе офиса')} ${baht(f.office?.op)}, ${trRu('на руках у сотрудников')} ${baht(f.onHand?.op)}` : trRu('наличный приход за сегодня (ИИ-касса ещё не заполнена)'))}
        ${tile(trRu('🔒 Залоговая касса'), baht(f.depositsHeld), ai ? `${trRu('в залоговом сейфе')} ${baht(f.office?.dep)}, ${trRu('на руках')} ${baht(f.onHand?.dep)}` : trRu('залоги на руках по отчётам группы'))}
        ${tile(trRu('📈 Прибыль сегодня'), `${today.profit >= 0 ? '+' : ''}${baht(today.profit)}`, `${trRu('выручка')} ${baht(today.revenue)} − ${trRu('расходы')} ${baht(today.expenses)}${today.expensesKnown ? '' : trRu(' (расходов за день нет)')}`, today.profit < 0 ? 'bad' : '')}
        ${tile(`📅 ${trRu('Прибыль:')} ${monthLabel}`, `${month.profit >= 0 ? '+' : ''}${baht(month.profit)}`, `${trRu('выручка')} ${baht(month.revenue)} − ${trRu('расходы')} ${baht(month.expenses)}${f.audit && !f.audit.done ? trRu(' · ⚠ не сверено') : ''}`, month.profit < 0 ? 'bad' : '')}
      </div>`;
    }

    /* --------------------------------------------- Журнал денег за день */

    async function loadJournal() {
      if (!st.jDay) return;
      st.jLoading = true;
      try {
        st.journal = await api(`/finance/journal?day=${st.jDay}`);
      } catch {
        st.journal = null;
      }
      st.jLoading = false;
      ctx.rerender();
    }

    const shiftDay = (d, n) => bkk(Date.parse(`${d}T12:00:00+07:00`) + n * DAY_MS);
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
    const jSrc = (x) => (x.src === 'acc' ? ('<span class="fin-src fin-src--acc">🟣 ' + trRu('Бухгалтер') + '</span>') : `<span class="fin-src fin-src--grp">🟢 ${x.portal ? trRu('Портал') : trRu('Группа')}</span>`);
    const jBadge = (status) => (J_STATUS[status] ? `<span class="jr-small ${J_STATUS[status][1]}">${esc(J_STATUS[status][0])}</span>` : '');
    const jPass = (x) => (!st.jOnlyBad || J_BAD.has(x.status)) && (st.jType === 'all' || (st.jType === 'vehicle' ? x.type === 'vehicle' : st.jType === 'expense' ? x.type === 'expense' : true));
    function jItem(x) {
      const what = [x.title && trRu(x.title), x.category && trRu(x.category), x.vehicle].filter(Boolean).join(' · ');
      const src = x.src === 'group' && x.text ? `<details class="fin-ai-src"><summary>${trRu('текст')}</summary><pre class="fin-template">${esc(x.text)}</pre></details>` : x.text && x.src === 'acc' ? `<span class="muted jr-small">«${esc(x.text)}»</span>` : '';
      return `<li class="fin-j${J_BAD.has(x.status) ? ' fin-j--bad' : ''}">
        <div>${jSrc(x)} <span class="muted jr-small">${x.src === 'acc' ? trRu('из отчёта за день') : esc(when(x.at))}${x.author && x.src === 'group' ? ` · ${esc(x.author)}` : ''}</span> ${plates(x.plates)} ${jBadge(x.status)}</div>
        <div><b>${esc(what)}</b> — ${esc(jMoney(x))}${x.src === 'group' && x.plates?.[0] && !x.portal ? journalLink(x.plates[0]) : ''}</div>${src}
      </li>`;
    }
    function renderJournal() {
      const j = st.journal;
      const d = st.jDay;
      if (!d) return '';
      const today = bkk(Date.now());
      const chip = (key, val, label) => `<button type="button" class="chip" data-fin-j="${key}:${val}" aria-pressed="${String(st[key]) === String(val)}">${esc(label)}</button>`;
      const head = `<div class="fin-jbar">
          <button type="button" class="btn btn--small" data-fin-jday="-1" aria-label="${trRu('Предыдущий день')}">←</button>
          <input class="search fin-jdate" type="date" value="${esc(d)}" max="${esc(today)}" data-fin-jdate>
          <button type="button" class="btn btn--small" data-fin-jday="1" aria-label="${trRu('Следующий день')}"${d >= today ? ' disabled' : ''}>→</button>
          <div class="chips">${chip('jMode', 'feed', trRu('Лента'))}${chip('jMode', 'pairs', trRu('Парами'))}</div>
          <div class="chips">${chip('jOnlyBad', false, trRu('Все строки'))}${chip('jOnlyBad', true, trRu('Только расхождения'))}</div>
          <div class="chips">${chip('jType', 'all', trRu('Все статьи'))}${chip('jType', 'vehicle', trRu('Машины'))}${chip('jType', 'expense', trRu('Расходы'))}</div>
        </div>`;
      if (!j || j.day !== d) return section('journal', trRu('Журнал денег'), `${head}<p class="muted">${st.jLoading ? trRu('Загружаем…') : trRu('Нет данных.')}</p>`);
      const r = j.report;
      const info = r ? `<p class="muted jr-small">🟣 ${trRu('Отчёт бухгалтера:')} ${esc(r.author || '—')}, ${esc(when(r.at))}${r.file ? ` · <a href="/api/staff/finance/recon/file?id=${r.id}" target="_blank" rel="noopener">${trRu('открыть отчёт')}</a>` : ''} · ${trRu('касса')} ${esc(baht(r.vault))} → ${esc(baht(r.closing))}</p>`
        : ('<p class="muted jr-small">🟣 ' + trRu('Отчёта бухгалтера за этот день нет — видно только рабочую группу.') + '</p>');
      let body;
      if (st.jMode === 'pairs') {
        const rows = j.rows.filter((row) => (!st.jOnlyBad || J_BAD.has(row.status)) && (st.jType === 'all' || row.type === st.jType));
        const cell = (list) => (list.length ? `<ul class="fin-jcell">${list.map((x) => `<li>${esc([x.title && trRu(x.title), x.category && trRu(x.category)].filter(Boolean).join(' · '))}: <b>${esc(jMoney(x))}</b>${x.src === 'group' ? ` <span class="muted jr-small">${esc(when(x.at))}${x.author ? ` · ${esc(x.author)}` : ''}</span>` : ''}</li>`).join('')}</ul>` : '<span class="muted">—</span>');
        body = rows.length ? `<div class="table-wrap"><table class="fin-table fin-jpairs"><thead><tr><th>${trRu('Машина / статья')}</th><th>🟢 ${trRu('Рабочая группа')}</th><th>🟣 ${trRu('Бухгалтер')}</th><th></th></tr></thead><tbody>
          ${rows.map((row) => `<tr class="${J_BAD.has(row.status) ? 'fin-j--bad' : ''}"><td>${row.type === 'vehicle' ? `${plates(row.plates)}${row.otherPlate ? (' <span class="muted jr-small">' + trRu('(номер расходится)') + '</span>') : ''} ` : ''}${esc(trRu(row.title || ''))}</td>
            <td>${cell(row.group)}</td><td>${cell(row.acc)}</td><td>${jBadge(row.status)}</td></tr>`).join('')}</tbody></table></div>` : ('<p class="muted">' + trRu('Ничего не найдено.') + '</p>');
      } else {
        const list = j.feed.filter(jPass);
        body = list.length ? `<ul class="fin-ops">${list.map(jItem).join('')}</ul>` : ('<p class="muted">' + trRu('Ничего не найдено.') + '</p>');
      }
      const totals = j.totals ? `<details class="fin-ai-src"><summary>${trRu('Итоги дня (как в «Сверке»)')}</summary><div class="table-wrap"><table class="fin-table"><tbody>
        ${j.totals.map((t) => `<tr><td>${esc(RECON_KEYS[t.key] || t.key)}</td><td class="fin-num">🟣 ${esc(baht(t.accountant))}</td><td class="fin-num">🟢 ${esc(baht(t.portal))}</td><td class="fin-num ${t.ok ? 'fin-ok' : 'fin-less'}">${t.ok ? '✓' : esc(signed(t.diff))}</td></tr>`).join('')}
        </tbody></table></div></details>` : '';
      const intro = trRu('Все движения денег за день из обоих чатов: 🟢 рабочая группа (отчёты с деньгами, «Expense:», сдача кассы, «＋ Операция» и чеки) и 🟣 отчёт бухгалтера. ')
        + trRu('У каждой строки метка: есть в обоих, только в одном, суммы разные. «Парами» — рядом то, что совпало.');
      return section('journal', `${trRu('Журнал денег')} — ${day(d)}`, `${head}${info}
        <p class="muted jr-small">${trRu('В группе:')} ${j.counts.group} · ${trRu('у бухгалтера:')} ${j.counts.acc}${j.counts.diff ? ` · <b class="fin-less">${trRu('расхождений:')} ${j.counts.diff}</b>` : ''}</p>
        ${body}${totals}`, intro);
    }

    /* ---------------------------------------- Сверка с отчётом бухгалтера */

    async function uploadReport(file) {
      if (!file) return;
      if (file.size > 15 * 1024 * 1024) { st.reconMsg = { kind: 'error', text: trRu('Файл больше 15 МБ.') }; ctx.rerender(); return; }
      st.reconMsg = { kind: 'ok', text: trRu('Загружаем отчёт…') };
      ctx.rerender();
      try {
        const dataUrl = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result);
          r.onerror = reject;
          r.readAsDataURL(file);
        });
        await send('/finance/recon/upload', JSON.stringify({ file: dataUrl, name: file.name }), 'application/json');
        st.reconMsg = { kind: 'ok', text: trRu('✓ Отчёт загружен — ИИ разбирает его (до минуты), сверка обновится сама.') };
        ctx.rerender();
        setTimeout(load, 15000);
        setTimeout(load, 45000);
      } catch (err) {
        st.reconMsg = { kind: 'error', text: ERRORS[err.code] || trRu('Не удалось загрузить отчёт.') };
        ctx.rerender();
      }
    }

    function reconDay(x, canManage) {
      const open = st.reconOpen.has(x.day);
      if (x.status === 'no_report') {
        return `<li class="fin-recon fin-recon--none"><div class="fin-recon__head"><b>${esc(day(x.day))}</b> <span class="pill">⏳ ${trRu('нет отчёта бухгалтера')}</span>
          <span class="muted jr-small">${trRu('в портале: выручка')} ${esc(baht(x.portal.revenue))}, ${trRu('расходы')} ${esc(baht(x.portal.expenses))}</span></div></li>`;
      }
      const r = x.report;
      const bad = x.totals.filter((t) => !t.ok).length + x.vehicles.filter((v) => ['diff', 'not_in_portal', 'not_in_report'].includes(v.status)).length + x.self.length;
      const head = `<b>${esc(day(x.day))}</b> ${x.status === 'ok' ? ('<span class="pill pill--free">✅ ' + trRu('сходится') + '</span>') : `<span class="pill pill--rent">⚠️ ${trRu('расхождений:')} ${bad}</span>`}
        <span class="muted jr-small">${trRu('касса')} ${esc(baht(r.vault))} → ${esc(baht(r.closing))}${r.foreign.length ? ` · ${trRu('валюта:')} ${esc(r.foreign.map((f) => `${num(f.amount)} ${f.currency}`).join(', '))}` : ''}</span>`;
      if (!open) return `<li class="fin-recon"><button type="button" class="fin-recon__head link-plain" data-fin-recon="${esc(x.day)}" aria-expanded="false">${head} <span class="muted">▸</span></button></li>`;
      const totals = `<div class="table-wrap"><table class="fin-table"><thead><tr><th>${trRu('Статья')}</th><th class="fin-num">${trRu('Бухгалтер')}</th><th class="fin-num">${trRu('Портал')}</th><th class="fin-num">${trRu('Разница')}</th></tr></thead><tbody>
        ${x.totals.map((t) => `<tr><td>${esc(RECON_KEYS[t.key] || t.key)}</td><td class="fin-num">${esc(baht(t.accountant))}</td><td class="fin-num">${esc(baht(t.portal))}</td>
          <td class="fin-num ${t.ok ? 'fin-ok' : 'fin-less'}">${t.ok ? '✓' : esc(signed(t.diff))}</td></tr>`).join('')}</tbody></table></div>`;
      const amt = (o) => (o ? [o.revenue && `${trRu('выручка')} ${baht(o.revenue)}`, o.prepaid && `${trRu('предоплата')} ${baht(o.prepaid)}`, o.deposit && `${trRu('залог')} ${baht(o.deposit)}`, o.returned && `${trRu('вернули')} ${baht(o.returned)}`].filter(Boolean).join(' · ') || '—' : '—');
      const cars = x.vehicles.length ? `<h4>${trRu('По машинам')}</h4><div class="table-wrap"><table class="fin-table"><thead><tr><th>${trRu('Машина')}</th><th>${trRu('У бухгалтера')}</th><th>${trRu('В портале')}</th><th></th></tr></thead><tbody>
        ${x.vehicles.map((v) => `<tr><td><span class="plate">#${esc(v.plate)}</span>${v.otherPlate ? ` → <span class="plate">#${esc(v.otherPlate)}</span> <span class="muted jr-small">${trRu('у бухгалтера → в портале')}${v.portalName ? ` (${esc(v.portalName)})` : ''}</span>` : ''} ${esc(v.name)}${v.combined ? (' <span class="muted jr-small">' + trRu('(в группе одним отчётом)') + '</span>') : ''}</td><td>${esc(amt(v.accountant))}${v.lines.length ? `<div class="muted jr-small">${esc(v.lines.join(' · '))}</div>` : ''}</td>
          <td>${esc(amt(v.portal))}</td><td class="${RECON_CAR[v.status][1]}">${esc(RECON_CAR[v.status][0])}${v.status !== 'ok' ? journalLink(v.plate) : ''}</td></tr>`).join('')}</tbody></table></div>` : '';
      const self = x.self.length ? `<div class="fin-warn">⚠️ <b>${trRu('Ошибки в самом отчёте')}</b><ul>${x.self.map((i) => `<li>${esc(RECON_SELF[i.code] ? RECON_SELF[i.code]({ ...i, expected: baht(i.expected), actual: baht(i.actual) }) : i.code)}</li>`).join('')}</ul></div>` : '';
      const unsure = r.unsure.length ? `<p class="muted jr-small">❓ ${trRu('ИИ не уверен:')} ${esc(r.unsure.join(' · '))}</p>` : '';
      const exp = r.expenses.length ? `<details class="fin-ai-src"><summary>${trRu('Расходы из отчёта')} (${r.expenses.length})</summary><ul class="fin-list">${r.expenses.map((e) => `<li>${esc(e.category)} · ${esc(e.text)} — <b>${esc(`${num(e.amount)} ${e.currency}`)}</b></li>`).join('')}</ul></details>` : '';
      const btns = canManage ? `<div class="fin-disc-btns"><button type="button" class="btn btn--small" data-fin-reparse="${r.id}">${trRu('Разобрать заново')}</button>
        <button type="button" class="btn btn--small" data-fin-notreport="${r.id}">${trRu('Это не отчёт')}</button></div>` : '';
      return `<li class="fin-recon fin-recon--open">
        <button type="button" class="fin-recon__head link-plain" data-fin-recon="${esc(x.day)}" aria-expanded="true">${head} <span class="muted">▾</span></button>
        <p class="muted jr-small">${trRu('Отчёт:')} ${esc(r.author || '—')}, ${esc(when(r.at))}${r.source === 'upload' ? trRu(' (загружен вручную)') : ''}${r.file ? ` · <a href="/api/staff/finance/recon/file?id=${r.id}" target="_blank" rel="noopener">${trRu('открыть отчёт')}</a>` : ''}
          · ${trRu('строк: приход')} ${r.counts.income}, ${trRu('возвраты')} ${r.counts.returned}, ${trRu('расходы')} ${r.counts.expenses}${r.handover ? ` · ${trRu('внесено в кассу не как выручка:')} ${esc(baht(r.handover))}` : ''}</p>
        ${self}${totals}${cars}${unsure}${exp}${btns}
      </li>`;
    }

    function renderRecon() {
      const r = st.recon;
      if (!r) return '';
      const intro = trRu('Бухгалтер каждый день ставит отчёт кассы в свою группу WhatsApp. Наблюдатель читает её (только читает), ИИ разбирает отчёт в цифры, ')
        + trRu('а портал сверяет день с «Финансами»: выручку, предоплаты броней, залоги, расходы и каждую машину. Плюс проверяет сам отчёт: сходятся ли суммы и касса с прошлым днём. ')
        + trRu('Валюта — по курсу дня. Разница до 150 ฿ (или 3%) — не ошибка: это курс валют.');
      const group = r.group ? `<p class="note">💰 ${trRu('Отчёты — из группы')} «${esc(r.group)}».</p>`
        : `<p class="warn">${trRu('Группа бухгалтера не выбрана — «Настройки» → «Наблюдатель» → «Группа бухгалтера». Пока можно загружать отчёты вручную.')}</p>`;
      const upload = r.canManage ? `<label class="btn btn--small"><span>📤 ${trRu('Загрузить отчёт (фото,')} PDF, Excel)</span><input type="file" accept="image/*,.pdf,.xlsx,.csv" data-fin-recon-upload hidden></label>` : '';
      const list = r.days.length ? `<ul class="fin-recon-list">${r.days.map((x) => reconDay(x, r.canManage)).join('')}</ul>`
        : `<p class="muted">${r.firstReport ? trRu('За этот период отчётов бухгалтера нет.') : trRu('Отчётов бухгалтера ещё не было — первый появится, когда бухгалтер поставит его в группу (или загрузите вручную).')}</p>`;
      const msgs = r.canManage && r.messages.length ? `<details class="fin-ai-src"><summary>${trRu('Сообщения группы бухгалтера')} (${r.messages.length})</summary><ul class="fin-list">
        ${r.messages.map((m) => `<li><span class="muted">${esc(when(m.at))} · ${esc(m.author || '—')}</span> <span class="pill">${esc(RECON_MSG[m.status] || m.status)}</span>${m.day ? ` ${trRu('за')} ${esc(day(m.day))}` : ''}
          ${m.text ? `<span class="muted jr-small">${esc(m.text.slice(0, 120))}</span>` : ''}${m.error ? ` <span class="fin-less jr-small">${esc(m.error)}</span>` : ''}
          ${m.status === 'error' || m.status === 'not_report' || m.status === 'ignored' ? `<button type="button" class="link jr-small" data-fin-reparse="${m.id}">${trRu('разобрать заново')}</button>` : ''}</li>`).join('')}</ul></details>` : '';
      return section('recon', trRu('Сверка с бухгалтером'), `
        ${group}
        ${r.parsing ? `<p class="muted">🔁 ${trRu('Разбирается отчётов:')} ${r.parsing}…</p>` : ''}
        <div class="fin-disc-btns">${upload}</div>${status(st.reconMsg)}
        ${list}${msgs}`, intro);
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
        if (o.deposit) parts.push(`${trRu('залог')} ${baht(o.deposit)}`);
        if (o.moneyOut) parts.push(`${trRu('возвращено')} ${baht(o.moneyOut)}`);
        return `<li>
          <div><span class="jr-kind jr-kind--task">${esc(KIND[o.kind] || o.kind)}</span>${String(o.id).startsWith('pm') ? (' <span class="pill">＋ ' + trRu('Операция') + '</span>') : ''} <span class="muted">${esc(when(o.ts))} · ${esc(o.author)}</span> ${plates(o.plates)}</div>
          <div class="fin-op__money">${esc(parts.join(' · '))}${o.receiver ? ` <span class="muted">— ${trRu('принял(а)')} ${esc(o.receiver)}</span>` : ''}</div>
          ${String(o.id).startsWith('pm') ? (st.receipts?.canDelete ? `<button type="button" class="link jr-small fin-less" data-fin-moneydel="${esc(o.id)}">${trRu('удалить ошибочную запись')}</button>` : '') : journalLink(o.plates[0], trRu('Открыть в журнале'))}
        </li>`;
      }).join('');
      return `<section class="card fin-sec"><h3>${trRu('Деньги в отчётах группы и из «＋ Операция»')}</h3>
        <ul class="fin-ops">${items}</ul>${showAll('opsAll', d.operations.length, 30)}</section>`;
    }

    /** Деньги записаны в портале и ещё раз отчётом в группе — проверить и лишнее отметить в журнале */
    function renderDuplicates(d) {
      const list = d.duplicates || [];
      if (!list.length) return '';
      return `<div class="fin-warn fin-dup" data-fin-dup>⚠️ <b>${trRu('Возможно, деньги записаны дважды')}</b> — ${trRu('в портале и ещё раз отчётом в группе (та же машина и сумма):')}
        <ul>${list.map((x) => `<li><span class="plate">#${esc(x.plate)}</span> ${esc(baht(x.thb))} · ${trRu('в портале:')} ${esc(x.portalBy || '—')}, ${esc(when(x.portalAt))} · ${trRu('в группе:')} ${esc(x.author || '—')}, ${esc(when(x.at))}</li>`).join('')}</ul>
        <span class="muted jr-small">${trRu('Если это одна и та же оплата — отметьте отчёт группы «не учитывать» в «Журнале». Портал сам пишет такие отчёты в группу, сотрудникам дублировать их не нужно.')}</span></div>`;
    }

    function render() {
      const presets = PRESETS.map(([id, label]) => `<button type="button" class="chip" data-fin-preset="${id}" aria-pressed="${st.preset === id}">${esc(label)}</button>`).join('');
      if (st.failed) return `<div class="fin"><div class="chips">${presets}</div><div class="empty">${esc(st.failed)}</div></div>`;
      const d = st.data;
      if (!d) return `<div class="fin"><div class="chips">${presets}</div><div class="empty">${trRu('Загружаем…')}</div></div>`;
      const rates = Object.entries(d.rates.rates).filter(([c]) => ['USD', 'EUR', 'RUB', 'GBP'].includes(c)).map(([c, v]) => `${c} ${v}`).join(' · ');
      const nav = SECTIONS.map(([id, label]) => `<button type="button" class="link" data-fin-go="${id}">${esc(label)}</button>`).join('');
      return `
        <div class="fin${st.loading ? ' fin--loading' : ''}">
          ${renderNow()}
          <div class="chips">${presets}</div>
          <p class="muted jr-small">${esc(day(d.period.from))} — ${esc(day(d.period.to))} (${d.period.days} ${trRu('дн.) · всё в батах, валюты')} ${d.rates.approximate ? trRu('по примерному курсу') : `${trRu('по курсу на')} ${esc(when(d.rates.at))}`}: ${esc(rates)}</p>
          <nav class="fin-nav" aria-label="${trRu('Разделы')}">${nav}</nav>
          ${renderDuplicates(d)}
          ${renderRecon()}
          ${renderJournal()}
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
      const preset = el.closest('[data-fin-preset]');
      if (preset) { st.preset = preset.dataset.finPreset; st.upload = null; st.loansMsg = null; st.discMsg = null; load(); return true; }
      const go = el.closest('[data-fin-go]');
      if (go) { document.getElementById(`fin-${go.dataset.finGo}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return true; }
      const sort = el.closest('[data-fin-sort]');
      if (sort) { st.sort = sort.dataset.finSort; ctx.rerender(); return true; }
      const all = el.closest('[data-fin-all]');
      if (all) { st[all.dataset.finAll] = true; ctx.rerender(); return true; }
      const dec = el.closest('[data-fin-decide]');
      if (dec) { const [id, ok] = dec.dataset.finDecide.split(':'); dec.disabled = true; decide(Number(id), ok === '1'); return true; }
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
      const jday = el.closest('[data-fin-jday]');
      if (jday) { st.jDay = shiftDay(st.jDay, Number(jday.dataset.finJday)); loadJournal(); return true; }
      const jopt = el.closest('[data-fin-j]');
      if (jopt) {
        const [key, val] = jopt.dataset.finJ.split(':');
        st[key] = val === 'true' ? true : val === 'false' ? false : val;
        ctx.rerender();
        return true;
      }
      const rec = el.closest('[data-fin-recon]');
      if (rec) {
        const d = rec.dataset.finRecon;
        if (st.reconOpen.has(d)) st.reconOpen.delete(d); else st.reconOpen.add(d);
        ctx.rerender();
        return true;
      }
      const reparse = el.closest('[data-fin-reparse]');
      if (reparse) {
        reparse.disabled = true;
        send('/finance/recon/reparse', JSON.stringify({ id: Number(reparse.dataset.finReparse) }), 'application/json')
          .then(() => { st.reconMsg = { kind: 'ok', text: trRu('🔁 Разбираем заново — сверка обновится через минуту.') }; ctx.rerender(); setTimeout(load, 20000); })
          .catch(() => load());
        return true;
      }
      const notReport = el.closest('[data-fin-notreport]');
      if (notReport) {
        if (!window.confirm(trRu('Это не отчёт кассы? Он не будет участвовать в сверке.'))) return true;
        send('/finance/recon/ignore', JSON.stringify({ id: Number(notReport.dataset.finNotreport), ignored: true }), 'application/json').then(load).catch(() => load());
        return true;
      }
      const contract = el.closest('[data-fin-contract]');
      if (contract) { ctx.openContract(Number(contract.dataset.finContract)); return true; }
      if (el.closest('[data-fin-loans-open]')) { st.loansOpen = true; st.loansMsg = null; ctx.rerender(); return true; }
      if (el.closest('[data-fin-loans-cancel]')) { st.loansOpen = false; ctx.rerender(); return true; }
      return false;
    }

    function onChange(event) {
      const jdate = event.target.closest?.('[data-fin-jdate]');
      if (jdate) { if (/^\d{4}-\d{2}-\d{2}$/.test(jdate.value)) { st.jDay = jdate.value; loadJournal(); } return true; }
      const report = event.target.closest?.('[data-fin-recon-upload]');
      if (report) { uploadReport(report.files?.[0]); report.value = ''; return true; }
      const input = event.target.closest?.('[data-fin-cashbook]');
      if (!input) return false;
      uploadCashbook(input.files?.[0]);
      input.value = '';
      return true;
    }

    function onSubmit(event) {
      const form = event.target.closest?.('[data-fin-loans]');
      if (!form) return false;
      event.preventDefault();
      saveLoans(form.elements.loans.value);
      return true;
    }

    return { load, render, onClick, onChange, onSubmit };
  }

  window.STAFF_FINANCE = { create };
})();
