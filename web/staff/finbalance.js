/*
 * «Финансы» → «💼 Баланс и денежный поток» (сервер — server/src/balance.js, vehicleValues.js).
 * Только владелец и админ. Переключатели «Сегодня / Месяц / Прошлый месяц» и «฿ / $».
 * Баланс: деньги, дебиторка, техника (рыночная оценка), пассивы; свободные деньги и капитал.
 * Денежный поток — три колонки (сегодня | с 1-го | тот же период прошлого месяца).
 * Любая строка раскрывается: из чего она состоит. Тексты — trRu (словари tr.<язык>.js).
 */
(function () {
  'use strict';

  const VIEW_KEY = 'fin_bal_view';
  const CUR_KEY = 'fin_bal_cur';
  const read = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem(k, v); } catch { /* приватный режим */ } };

  function create(ctx) {
    const { api, esc } = ctx;
    const tr = (s, p) => window.trRu(s, p);
    const st = {
      view: ['today', 'month', 'prev'].includes(read(VIEW_KEY, 'today')) ? read(VIEW_KEY, 'today') : 'today',
      // По умолчанию баты, доллары рядом мелко (выбор «$» запоминается)
      cur: read(CUR_KEY, 'thb') === 'usd' ? 'usd' : 'thb',
      data: null, values: null, loading: false, failed: false, open: null, flowOpen: null, msg: null, ownFor: null, seq: 0
    };
    const ACC_NAMES = { alexey_usdt: tr('Алексей USDT'), alexey_rub: tr('Алексей рубли'), alexey_thb: tr('Алексей баты') };
    const ACC_SIGN = { THB: '฿', RUB: '₽' };
    const fmtNum = new Intl.NumberFormat(window.STAFF_LOCALE || 'ru-RU', { maximumFractionDigits: 0 });
    const fmtTime = new Intl.DateTimeFormat(window.STAFF_LOCALE || 'ru-RU', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' });
    const num = (n) => fmtNum.format(Math.round(n || 0));
    const ddmm = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '—');
    const span = (label) => {
      const [a, b] = String(label || '').split('..');
      if (!b) return ddmm(a);
      return a.slice(0, 7) === b.slice(0, 7) ? `${Number(a.slice(8, 10))}–${ddmm(b)}` : `${ddmm(a)}–${ddmm(b)}`;
    };
    const rate = () => Number(st.data?.balance?.rates?.USD) || 0;
    const usd = (n) => (rate() ? `${num(n / rate())} $` : '—');
    const thb = (n) => `${num(n)} ฿`;
    // Основная валюта экрана и вторая — мелко рядом
    const main = (n) => (st.cur === 'usd' && rate() ? usd(n) : thb(n));
    const both = (n) => (rate() ? (st.cur === 'usd' ? `${usd(n)} <span class="muted jr-small">(${esc(thb(n))})</span>` : `${esc(thb(n))} <span class="muted jr-small">(${esc(usd(n))})</span>`) : esc(thb(n)));
    const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${main(Math.abs(n))}`;

    async function load() {
      if (!ctx.isBoss?.()) return;
      const seq = ++st.seq;
      st.loading = true;
      ctx.rerender();
      try {
        const data = await api(`/finance/balance?view=${st.view}`);
        if (seq !== st.seq) return;
        st.data = data;
        st.failed = false;
      } catch {
        if (seq !== st.seq) return;
        st.failed = true;
      }
      st.loading = false;
      ctx.rerender();
    }

    async function loadValues() {
      try { st.values = await api('/finance/values'); } catch { st.values = null; }
      ctx.rerender();
    }

    /* ------------------------------------------------ строки баланса */

    const row = (key, label, value, { tone = '', note = '' } = {}) => `
      <button type="button" class="fin-bal__row${st.open === key ? ' is-open' : ''}${tone ? ` fin-bal__row--${tone}` : ''}" data-bal-open="${key}" aria-expanded="${st.open === key}">
        <span>${label}${note ? ` <span class="muted jr-small">${note}</span>` : ''}</span><b>${esc(main(value))}</b></button>
      ${st.open === key ? `<div class="fin-bal__more">${detail(key)}</div>` : ''}`;
    const total = (label, value) => `<div class="fin-bal__row fin-bal__total"><span>${label}</span><b>${esc(main(value))}</b></div>`;
    const list = (items, empty = tr('Пусто.')) => (items.length ? `<ul class="fin-bal__list">${items.join('')}</ul>` : `<p class="muted jr-small">${empty}</p>`);
    const li = (left, right) => `<li><span>${left}</span><b>${right}</b></li>`;
    const plates = (xs) => (xs || []).map((p) => `<span class="plate">#${esc(p)}</span>`).join(' ');

    const monthName = (m) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString(window.STAFF_LOCALE || 'ru-RU', { month: 'long', timeZone: 'UTC' });
    const openSum = (l) => (l.investorList || []).reduce((s, x) => s + Math.max(0, x.open || 0), 0);

    function detail(key) {
      const b = st.data.balance;
      const m = b.money;
      const r = b.recv;
      const l = b.liab;
      switch (key) {
        case 'cash': return `<p class="muted jr-small">${m.cashDay ? tr('По отчёту бухгалтера за {d} (наличные баты в кассе).', { d: ddmm(m.cashDay) }) : tr('Отчёта бухгалтера ещё нет.')}</p>`;
        case 'safe': return list(m.safe.map((x) => li(`${esc(num(x.amount))} ${esc(x.cur)}`, esc(thb(x.thb)))), tr('Валюты в сейфе нет.'));
        case 'account': return `<p class="muted jr-small">${m.accounts ? tr('Последняя сверка и движения после неё. Подробно — в блоке «🏦 Счета».') : tr('Счёт компании — из отчёта бухгалтера (Jet account).')}</p>`;
        case 'alexey': return `${list((m.accounts || []).filter((a) => a.key !== 'company' && a.amount !== null).map((a) => li(`${esc(ACC_NAMES[a.key])} <span class="muted jr-small">${tr('сверено')} ${esc(ddmm(a.day))}</span>`, `${esc(num(a.amount))} ${esc(ACC_SIGN[a.cur] || a.cur)}`)), tr('Остатки ещё не внесены: «🏦 Счета» → «Внести остатки».'))}`;
        case 'staff': return m.staffList && window.CashHand ? window.CashHand.render(m.staffList, { esc, tr, money: main, since: m.staffSince })
          : list(m.staff.map((p) => li(esc(p.name), esc(main(p.thb)))), tr('У сотрудников денег компании нет.'));
        case 'running': return list(r.debts.filter((d) => !d.overdue).map((d) => li(`${plates(d.plates)} ${tr('до')} ${esc(ddmm(d.due))}`, esc(main(d.amount)))));
        case 'late30': return list(r.debts.filter((d) => d.overdue && d.late <= 30).map((d) => li(`${plates(d.plates)} · ${tr('просрочено {n} дн.', { n: d.late })}`, esc(main(d.amount)))));
        case 'old': return `<p class="muted jr-small">${tr('Под вопросом: в собственный капитал не входит.')}</p>${list(r.debts.filter((d) => d.overdue && d.late > 30).map((d) => li(`${plates(d.plates)} · ${tr('просрочено {n} дн.', { n: d.late })}`, esc(main(d.amount)))))}`;
        case 'agents': case 'agentsOwe': return list(r.agentList.map((a) => li(`${esc(a.name)} <span class="muted jr-small">${tr('на руках')} ${esc(main(a.hand))} · ${tr('комиссия')} ${esc(main(a.commission))}${a.debt ? ` · ${tr('долг')} ${esc(main(a.debt))}` : ''}</span>`,
          `${a.net >= 0 ? '' : '−'}${esc(main(Math.abs(a.net)))}`)), tr('У агентов ничего нет.'));
        case 'vehicles': return vehiclesDetail();
        case 'deposits': return list(l.depositList.map((d) => li(`<span class="plate">#${esc(d.plate)}</span>`, esc(main(d.thb)))), tr('Залогов нет.'));
        case 'prepaid': return list(l.prepaidList.map((p) => li(`${plates(p.plates)} ${tr('с')} ${esc(ddmm(p.from))}`, esc(main(p.prepaid)))), tr('Предоплат нет.'));
        case 'investors': {
          // before — что были должны на первый день расчётов с инвестором
          const parts = (x) => [...(x.before ? [[tr('за время до {date}', { date: `${ddmm(x.start)}.${x.start.slice(0, 4)}` }), x.before]] : []), ...x.months.map((m) => [monthName(m.month), m.left])];
          const why = (x) => parts(x).map(([name, sum], i, all) => (all.length > 1 ? `${name} ${main(sum)}` : name)).join(', ');
          return `${list((l.investorList || []).map((x) => li(`${esc(x.name)}${why(x) ? ` <span class="muted jr-small">${esc(why(x))}</span>` : ''}`, esc(main(x.debt)))), tr('Долга инвесторам нет.'))}
          <p class="muted jr-small">${tr('Невыплаченное за закрытые месяцы. Текущий месяц станет долгом, когда закончится.')}${openSum(l) ? ` ${tr('Сейчас по нему ожидается {sum}.', { sum: esc(main(openSum(l))) })}` : ''} ${tr('Подробно — в блоке «📈 Инвесторы».')}</p>`;
        }
        case 'investorsOwe': return `${list((r.investorList || []).map((x) => li(esc(x.name), esc(main(x.owes)))), tr('Инвесторы нам не должны.'))}
          <p class="muted jr-small">${tr('Кредиты за машину, ремонт и выплаты превысили долю инвестора. Доля следующих месяцев гасит этот долг.')} ${tr('Подробно — в блоке «📈 Инвесторы».')}</p>`;
        case 'loans': return `${list(l.loanList.map((x) => li(`<span class="plate">#${esc(x.plate)}</span> <span class="muted jr-small">${tr('в месяц')} ${esc(thb(x.monthly))}${x.paidMonth ? ` · ${tr('в этом месяце заплачено')} ${esc(thb(x.paidMonth))}` : ''}${x.sold ? ` · ${tr('продана')}` : ''}</span>`, esc(main(x.remaining)))), tr('Кредитов нет.'))}
          <p class="muted jr-small">${tr('Остаток и платёж в месяц вносит админ: «Финансы» → «Машины» → «💳 Кредиты по машинам». Расход статьи «🏦 Кредит» по машине уменьшает остаток.')}</p>`;
        default: return '';
      }
    }

    function vehiclesDetail() {
      const v = st.values;
      if (!v) return `<p class="muted jr-small">${tr('Загружаем…')}</p>`;
      const s = v.summary || {};
      const status = s.status?.error ? `<p class="fin-bal__warn">⚠ ${tr('Последняя оценка не удалась:')} ${esc(s.status.error.detail || s.status.error.code)}</p>` : '';
      const rows = v.list.map((x) => {
        const what = x.src === 'own' ? `${tr('своя оценка')}${x.by ? ` · ${esc(x.by)}` : ''}`
          : x.src === 'market' ? `${tr('рыночная')}, ${esc(x.month.slice(5, 7))}.${esc(x.month.slice(0, 4))}, ${tr('по {n} объявл.', { n: x.n })}${x.approx ? ` · ${tr('приблизительно')}` : ''}`
            : tr('оценки ещё нет');
        const links = x.links?.length ? ` · ${x.links.slice(0, 4).map((a, i) => `<a href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">${i + 1}</a>`).join(' ')}` : '';
        const form = st.ownFor === x.plate ? `<form class="fin-bal__own" data-bal-own="${esc(x.plate)}">
            <input name="thb" class="search" inputmode="numeric" placeholder="${tr('Своя оценка, ฿')}" value="${x.src === 'own' ? esc(String(x.thb)) : ''}">
            <button type="submit" class="btn btn--small btn--primary">${tr('Сохранить')}</button>
            ${x.src === 'own' ? `<button type="button" class="btn btn--small" data-bal-own-clear="${esc(x.plate)}">${tr('Убрать свою')}</button>` : ''}
            <button type="button" class="btn btn--small" data-bal-own-cancel>${tr('Отмена')}</button></form>` : '';
        return `<li><span><span class="plate">#${esc(x.plate)}</span> ${esc(x.model)}${x.year ? ` ${esc(x.year)}` : ''}
          <span class="muted jr-small">${x.investor ? `📈 ${tr('машина инвестора, в сумму не входит')} · ` : ''}${what}${links}</span>
          <button type="button" class="link jr-small" data-bal-own-open="${esc(x.plate)}">✏️ ${tr('своя')}</button>${form}</span>
          <b>${x.src ? esc(main(x.thb)) : '—'}</b></li>`;
      });
      return `${status}<p class="muted jr-small">${tr('Счетовод ④ раз в полгода ищет объявления о продаже такой же модели и года в Таиланде и берёт среднюю цену (медиану). Меньше 3 объявлений — «приблизительно». Своя оценка важнее рыночной. Пробег не учитывается.')}
        ${s.models ? ` ${tr('Последняя оценка — {month}: моделей {n}, расход {usd} $.', { month: `${esc(s.month.slice(5, 7))}.${esc(s.month.slice(0, 4))}`, n: s.ok || 0, usd: s.usd || 0 })}` : ''}
        ${s.left ? ` ${tr('Ждут оценки: {n}.', { n: s.left })}` : ''}</p>
        <p><button type="button" class="btn btn--small" data-bal-estimate>🏷 ${tr('Оценить сейчас')}</button></p>
        ${list(rows, tr('Техники нет.'))}`;
    }

    /* ------------------------------------------------ денежный поток */

    const FLOW = [
      ['work', 'От работы (доход − расход)'], ['deposits', 'Залоги (взяли − вернули)'], ['prepaid', 'Предоплаты броней'],
      ['loans', 'Кредиты (платежи)'], ['vehicles', 'Техника (купили / продали)'], ['owner', 'Владелец (забрал / внёс)']
    ];
    // Какая колонка раскрывается по строке: «Сегодня» — день, иначе — месяц
    const flowCol = () => (st.view === 'today' ? 0 : 1);

    function flowTable() {
      const f = st.data.flow;
      const head = [st.view === 'prev' ? ddmm(f[0].label) : tr('сегодня'), span(f[1].label), `${st.view === 'prev' ? '' : `${tr('тот же период')} `}${span(f[2].label)}`];
      const col = flowCol();
      const cell = (x, k, i) => `<td class="fin-num${i === col ? ' fin-bal__hl' : ''}${x[k] < 0 ? ' fin-less' : ''}">${esc(signed(x[k]))}</td>`;
      const rows = FLOW.map(([k, label]) => `
        <tr class="fin-bal__frow${st.flowOpen === k ? ' is-open' : ''}" data-bal-flow="${k}"><th scope="row"><button type="button" class="link">${tr(label)}</button></th>${f.map((x, i) => cell(x, k, i)).join('')}</tr>
        ${st.flowOpen === k ? `<tr><td colspan="4">${flowDetail(k)}</td></tr>` : ''}`).join('');
      return `<div class="table-wrap"><table class="fin-table fin-bal__flow"><thead><tr><th>${tr('Денежный поток')}, ${st.cur === 'usd' && rate() ? '$' : '฿'}</th>${head.map((h, i) => `<th class="fin-num${i === col ? ' fin-bal__hl' : ''}">${esc(h)}</th>`).join('')}</tr></thead>
        <tbody>${rows}
          <tr class="fin-bal__sum"><th scope="row">${tr('Изменение денег')}</th>${f.map((x, i) => cell(x, 'change', i)).join('')}</tr>
          <tr class="fin-bal__sum"><th scope="row">${tr('Свободный поток')} <span class="muted jr-small">${tr('от работы − кредиты − покупка техники')}</span></th>${f.map((x, i) => cell(x, 'free', i)).join('')}</tr>
        </tbody></table></div>`;
    }

    function flowDetail(k) {
      const x = st.data.flow[flowCol()];
      const days = (x.days || []).filter((d) => d[k]);
      const extra = k === 'work' ? (d) => ` <span class="muted jr-small">${tr('доход')} ${esc(main(d.revenue))} − ${tr('расход')} ${esc(main(d.expenses))}</span>`
        : k === 'deposits' ? (d) => ` <span class="muted jr-small">${tr('взяли')} ${esc(main(d.depositsIn))} − ${tr('вернули')} ${esc(main(d.depositsOut))}</span>`
          : k === 'vehicles' ? (d) => ` <span class="muted jr-small">${tr('продали')} ${esc(main(d.sold))} − ${tr('купили')} ${esc(main(d.vehicleBuy))}</span>` : () => '';
      return list(days.map((d) => li(`${esc(ddmm(d.day))}${extra(d)}`, esc(signed(d[k])))), tr('За этот период движения нет.'));
    }

    /* ------------------------------------------------ экран */

    function render() {
      if (!ctx.isBoss?.()) return '';
      const views = [['today', tr('Сегодня')], ['month', tr('Месяц')], ['prev', tr('Прошлый месяц')]]
        .map(([id, label]) => `<button type="button" class="chip" data-bal-view="${id}" aria-pressed="${st.view === id}">${esc(label)}</button>`).join('');
      const curs = [['thb', '฿'], ['usd', '$']].map(([id, label]) => `<button type="button" class="chip" data-bal-cur="${id}" aria-pressed="${st.cur === id}">${label}</button>`).join('');
      const head = `<div class="fin-bal__head"><h2>💼 ${tr('Баланс и денежный поток')}</h2><div class="chips">${views}</div><div class="chips">${curs}</div></div>`;
      if (st.failed) return `<section class="fin-bal" id="fin-balance">${head}<div class="empty">${tr('Не удалось загрузить баланс.')}</div></section>`;
      if (!st.data) return `<section class="fin-bal" id="fin-balance">${head}<div class="empty">${tr('Загружаем…')}</div></section>`;
      const b = st.data.balance;
      const m = b.money;
      const r = b.recv;
      const l = b.liab;
      const v = b.vehicles;
      const when = b.snapshot ? tr('сохранён в конце дня') : st.view === 'prev' ? tr('посчитан сейчас (снимка дня нет — долги и агенты на сегодня)') : `${esc(fmtTime.format(new Date(b.at)))} — ${tr('предварительно (день не закрыт)')}`;
      const sub = `<p class="muted jr-small">💼 ${tr('Баланс на')} ${esc(ddmm(b.day))}, ${when}${rate() ? ` · ${tr('Курс')}: 1 $ = ${esc(String(Math.round(rate() * 100) / 100))} ฿${b.rates.closed ? ` (${tr('курс закрытого дня')})` : ''}` : ''}</p>`;
      const big = `<div class="stats fin-tiles fin-bal__big">
        <div class="stat fin-tile${b.free < 0 ? ' fin-tile--bad' : ''}"><div class="stat__label">${tr('Свободные деньги')}</div><div class="stat__value">${both(b.free)}</div>
          <div class="muted jr-small">${tr('деньги − залоги − предоплаты − комиссии агентам − долг инвесторам')}${l.loansDue ? ` · ${tr('кредиты к оплате до конца месяца')}: ${esc(main(l.loansDue))}` : ''}</div></div>
        <div class="stat fin-tile${b.equity < 0 ? ' fin-tile--bad' : ''}"><div class="stat__label">${tr('Собственный капитал')}</div><div class="stat__value">${both(b.equity)}</div>
          <div class="muted jr-small">${tr('деньги + дебиторка (без «> 30 дн») + техника − все пассивы')}</div></div></div>`;
      const vehNote = `${tr('Оценено машин')}: ${v.count}${v.own ? `, ${tr('своя оценка')}: ${v.own}` : ''}${v.approx ? `, ${tr('приблизительно')}: ${v.approx}` : ''}${v.missing ? `, ${tr('без оценки')}: ${v.missing}` : ''}`;
      const grid = `<div class="fin-bal__grid">
        <div class="fin-bal__group"><h3>${tr('Деньги')}</h3>
          ${row('cash', tr('Касса ฿'), m.cash)}${row('safe', tr('Валюта в сейфе'), m.safeThb)}${row('account', tr('Счёт компании'), m.account)}
          ${m.accounts ? row('alexey', tr('Счета Алексея'), m.alexey, { note: m.alexeyReady ? '' : tr('остаток не задан') }) : ''}
          ${row('staff', tr('У сотрудников (не сдали)'), m.staffThb)}${total(tr('Итого'), m.total)}</div>
        <div class="fin-bal__group"><h3>${tr('Дебиторка')}</h3>
          ${row('running', tr('Клиенты, аренда идёт'), r.running)}${row('late30', tr('Клиенты, просрочено ≤ 30 дн'), r.late30)}
          ${row('old', `⚠ ${tr('Клиенты, просрочено > 30 дн')}`, r.old, { tone: 'warn', note: tr('под вопросом') })}
          ${row('agents', tr('Агенты (наличные − комиссия)'), r.agents)}
          ${r.investors ? row('investorsOwe', tr('Инвесторы должны нам'), r.investors) : ''}${total(tr('Итого'), r.total)}</div>
        <div class="fin-bal__group"><h3>${tr('Техника')} <span class="muted jr-small">${tr('рыночная оценка')}${v.estimated ? `, ${esc(v.estimated.slice(5, 7))}.${esc(v.estimated.slice(0, 4))}` : ''}</span></h3>
          ${row('vehicles', esc(vehNote), v.total)}${v.later ? `<p class="muted jr-small">≈ ${tr('Приблизительно: в этом месяце технику ещё не оценивали, взята оценка за {month}.', { month: `${esc(v.estimated.slice(5, 7))}.${esc(v.estimated.slice(0, 4))}` })}</p>` : ''}${v.investors?.count ? `<p class="muted jr-small">📈 ${tr('Машины инвесторов — отдельно: {n}, оценка {sum}. В сумму не входят.', { n: v.investors.count, sum: esc(main(v.investors.total)) })}</p>` : ''}</div>
        <div class="fin-bal__group"><h3>${tr('Пассивы')}</h3>
          ${row('deposits', tr('Залоги клиентов'), l.deposits)}${row('prepaid', tr('Предоплаты броней'), l.prepaid)}
          ${row('agentsOwe', tr('Комиссии агентам к выплате'), l.agents)}${row('investors', tr('Инвесторам к выплате'), l.investors)}${row('loans', tr('Кредиты, остаток долга'), l.loans)}${total(tr('Итого'), l.total)}</div>
      </div>`;
      return `<section class="fin-bal${st.loading ? ' fin--loading' : ''}" id="fin-balance">${head}${sub}${big}${grid}${flowTable()}${st.msg ? `<p class="jr-small">${esc(st.msg)}</p>` : ''}</section>`;
    }

    function onClick(event) {
      const el = event.target;
      const view = el.closest('[data-bal-view]');
      if (view) { st.view = view.dataset.balView; write(VIEW_KEY, st.view); st.flowOpen = null; load(); return true; }
      const cur = el.closest('[data-bal-cur]');
      if (cur) { st.cur = cur.dataset.balCur; write(CUR_KEY, st.cur); ctx.rerender(); return true; }
      const open = el.closest('[data-bal-open]');
      if (open) {
        const key = open.dataset.balOpen;
        st.open = st.open === key ? null : key;
        if (st.open === 'vehicles' && !st.values) loadValues();
        ctx.rerender();
        return true;
      }
      const flow = el.closest('[data-bal-flow]');
      if (flow) { const k = flow.dataset.balFlow; st.flowOpen = st.flowOpen === k ? null : k; ctx.rerender(); return true; }
      const ownOpen = el.closest('[data-bal-own-open]');
      if (ownOpen) { st.ownFor = ownOpen.dataset.balOwnOpen; ctx.rerender(); return true; }
      if (el.closest('[data-bal-own-cancel]')) { st.ownFor = null; ctx.rerender(); return true; }
      const clear = el.closest('[data-bal-own-clear]');
      if (clear) { saveOwn(clear.dataset.balOwnClear, 0); return true; }
      if (el.closest('[data-bal-estimate]')) { estimate(); return true; }
      return false;
    }

    function onSubmit(event) {
      const form = event.target.closest?.('[data-bal-own]');
      if (!form) return false;
      event.preventDefault();
      saveOwn(form.dataset.balOwn, form.elements.thb.value);
      return true;
    }

    async function saveOwn(plate, value) {
      try {
        await api('/finance/values/own', { body: { plate, thb: value } });
        st.ownFor = null;
        st.msg = null;
        await Promise.all([loadValues(), load()]);
      } catch (err) {
        st.msg = err.code === 'bad_sum' ? tr('Оценка — числом в батах.') : tr('Не удалось сохранить.');
        ctx.rerender();
      }
    }

    async function estimate() {
      try {
        const r = await api('/finance/values/run', { body: {} });
        st.msg = r.left ? tr('Оцениваем — до 10 моделей за раз, это займёт несколько минут. Ждут оценки: {n}.', { n: r.left }) : tr('Все модели уже оценены. Заново — через полгода после прошлой оценки.');
      } catch {
        st.msg = tr('Не удалось запустить оценку.');
      }
      ctx.rerender();
    }

    return { load, render, onClick, onSubmit };
  }

  window.STAFF_FIN_BALANCE = { create };
})();
