/*
 * Инвесторы (сервер — server/src/investor.js, решение владельца 24.12). Три экрана на одних и тех же частях:
 *   create  — вкладка «Инвестор»: кабинет инвестора «📈 Мои машины»; «👁 Глазами инвестора» — он же для владельца и админа;
 *   finance — «Финансы» → «📈 Инвесторы»: ожидается, задолженность, все движения «Инвестору / Нам», «Записать выплату» (владелец и админ);
 *   report  — «📊 Отчёт по машине» из карточки техники: доходы, все расходы, доля инвестора, прибыль (владелец и админ).
 * У каждой машины — календарь (аренды, брони, ремонты, значки расходов: месяц — одна строка) и движения «По дням» / «По статьям».
 * Период везде выбирается одинаково: месяц, квартал, (полгода,) год или свои даты.
 * Инвестор видит аренду, свой процент и свои расходы; клиентов, допов, топлива и такси в кабинете нет.
 * Тексты — trRu (словари tr.<язык>.js).
 */
(function () {
  'use strict';

  const TYPE_ICON = { scooter: '🛵', motorcycle: '🏍', car: '🚗' };
  const tr = (s, p) => window.trRu(s, p);
  const BKK = 7 * 3600000;
  const todayIso = () => new Date(Date.now() + BKK).toISOString().slice(0, 10);
  const shift = (m, n) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7);
  const lastDay = (m) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
  // Известен только месяц платежа (кредит по плану) — «11.2025», а не 1-е число
  const dayOf = (x) => (x.monthly ? `${x.day.slice(5, 7)}.${x.day.slice(0, 4)}` : dm(x.day));
  const dm = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : '…');
  const locale = () => window.STAFF_LOCALE || 'ru-RU';
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const num = (n) => new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 }).format(Math.abs(Math.round(n || 0)));
  const money = (n) => `${Math.round(n || 0) < 0 ? '−' : ''}${num(n)}\u00a0฿`;
  /** Даты аренды; без даты возврата — «с 12.11» */
  const dates = (from, to) => (to ? `${dm(from)} – ${dm(to)}` : tr('с {date}', { date: dm(from) }));
  const minus = (n) => money(-Math.round(n || 0));
  const monthOf = (m, year = true) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString(locale(), { month: 'long', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
  /** «ноября» — для «с ноября»: месяц из даты «1 ноября» */
  const monthFrom = (m) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString(locale(), { day: 'numeric', month: 'long', timeZone: 'UTC' }).replace(/\d+/g, '').trim();
  const tone = (n) => (Math.round(n || 0) < 0 ? 'bad' : 'good');
  const daysOf = (a, b) => (b % 10 === 1 && b % 100 !== 11 ? tr('{a} из {b} дня', { a, b }) : tr('{a} из {b} дней', { a, b }));

  /** Экран перерисовали, пока человек печатал: вернуть курсор в то же поле (набранное хранит сама форма) */
  function keepFocus() {
    const el = document.activeElement;
    const form = el?.closest?.('[data-iv-pay], [data-ivp-own]');
    if (!form || !el.name) return;
    const sel = `${form.dataset.ivPay ? `[data-iv-pay="${form.dataset.ivPay}"]` : `[data-ivp-own="${form.dataset.ivpOwn}"]`} [name="${el.name}"]`;
    const pos = el.selectionStart;
    requestAnimationFrame(() => {
      const box = document.querySelector(sel);
      if (!box || box === document.activeElement) return;
      box.focus();
      try { box.setSelectionRange(pos, pos); } catch { /* поле с датой */ }
    });
  }

  /* ------------------------------------------------------------ Период */

  const STEP = { month: 1, quarter: 3, half: 6, year: 12 };
  const MODES = { month: 'Месяц', quarter: 'Квартал', half: 'Полгода', year: 'Год', all: 'Всё время', own: 'Свой период' };

  function makePeriod(name, modes, onChange) {
    const p = { mode: 'month', anchor: todayIso().slice(0, 7), from: '', to: '' };
    // Набранные, но ещё не показанные даты «Своего периода»
    let draft = null;
    function read() {
      const form = document.querySelector(`[data-ivp-own="${name}"]`);
      if (form) draft = { from: form.elements.from.value, to: form.elements.to.value };
    }
    // Начало квартала, полугодия, года — по календарю
    const start = () => {
      const step = STEP[p.mode];
      const m = Number(p.anchor.slice(5, 7)) - 1;
      return shift(p.anchor, -(m % step));
    };
    const range = () => {
      if (p.mode === 'own') return { from: p.from, to: p.to };
      // «Всё время»: где начало, знает сервер — он ограничит сам
      if (p.mode === 'all') return { from: '2000-01-01', to: lastDay(todayIso().slice(0, 7)) };
      const a = start();
      return { from: `${a}-01`, to: lastDay(shift(a, STEP[p.mode] - 1)) };
    };
    function label() {
      const a = start();
      const y = a.slice(0, 4);
      if (p.mode === 'month') return cap(monthOf(a));
      if (p.mode === 'quarter') return tr('{n} квартал {y}', { n: Math.floor((Number(a.slice(5, 7)) - 1) / 3) + 1, y });
      if (p.mode === 'half') return a.slice(5, 7) === '01' ? tr('1-е полугодие {y}', { y }) : tr('2-е полугодие {y}', { y });
      return y;
    }
    /** shown — период, который посчитал сервер ({ from, to, open }); min — с какого месяца есть данные */
    function html(esc, shown, min = '') {
      const chips = modes.map((id) => `<button type="button" class="chip" data-ivp-mode="${id}" aria-pressed="${p.mode === id}">${esc(tr(MODES[id]))}</button>`).join('');
      if (p.mode === 'own') {
        return `<div class="chips">${chips}</div><form class="iv-own" data-ivp-own="${name}">
          <label>${esc(tr('с'))} <input class="search" type="date" name="from" value="${esc(draft?.from ?? p.from)}" required></label>
          <label>${esc(tr('по'))} <input class="search" type="date" name="to" value="${esc(draft?.to ?? p.to)}" required></label>
          <button type="submit" class="btn btn--small btn--primary">${esc(tr('Показать'))}</button></form>`;
      }
      if (p.mode === 'all') return `<div class="chips">${chips}</div><div class="iv-nav"><b>${esc(tr('Всё время'))}</b><span class="muted jr-small">${esc(shown ? `${dm(shown.from)}.${shown.from.slice(0, 4)} – ${dm(shown.to)}.${shown.to.slice(0, 4)}` : '')}</span></div>`;
      const r = range();
      const now = todayIso();
      const open = shown?.open ? (p.mode === 'month' ? tr('месяц ещё идёт') : tr('период ещё идёт')) : '';
      // Первый месяц расчётов может быть неполным — тогда показываем его дни
      const dates = shown && (p.mode !== 'month' || shown.from.slice(8) !== '01') ? `${dm(shown.from)}.${shown.from.slice(0, 4)} – ${dm(shown.to)}.${shown.to.slice(0, 4)}` : '';
      return `<div class="chips">${chips}</div><div class="iv-nav">
        <button type="button" class="btn btn--small" data-ivp-go="-1" aria-label="${esc(tr('Раньше'))}"${min && r.from <= `${min}-01` ? ' disabled' : ''}>◀</button>
        <b>${esc(label())}</b>
        <button type="button" class="btn btn--small" data-ivp-go="1" aria-label="${esc(tr('Позже'))}"${r.to >= lastDay(now.slice(0, 7)) ? ' disabled' : ''}>▶</button>
        <span class="muted jr-small">${esc([dates, open].filter(Boolean).join(' · '))}</span></div>`;
    }
    function onClick(target) {
      const mode = target.closest('[data-ivp-mode]');
      if (mode) {
        const next = mode.dataset.ivpMode;
        if (next === 'own' && !['own', 'all'].includes(p.mode)) Object.assign(p, range());
        if (next === 'own' && p.mode === 'all') Object.assign(p, { from: `${todayIso().slice(0, 4)}-01-01`, to: todayIso() });
        draft = null;
        p.mode = next;
        onChange();
        return true;
      }
      const go = target.closest('[data-ivp-go]');
      if (go) { p.anchor = shift(start(), Number(go.dataset.ivpGo) * STEP[p.mode]); onChange(); return true; }
      return false;
    }
    function onSubmit(target) {
      const form = target.closest('[data-ivp-own]');
      if (!form) return false;
      const { from, to } = form.elements;
      if (from.value && to.value) { [p.from, p.to] = [from.value, to.value].sort(); draft = null; form.remove(); onChange(); }
      return true;
    }
    return { html, read, onClick, onSubmit, params: range, mode: () => p.mode, reset: () => { draft = null; Object.assign(p, { mode: 'month', anchor: todayIso().slice(0, 7), from: '', to: '' }); } };
  }

  /* ------------------------------------------------------------ Общие части */

  const line = (esc, label, value, { cls = '', sub = '' } = {}) => `<div class="iv-line${cls ? ` iv-line--${cls}` : ''}"><span>${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ''}</span><b>${esc(value)}</b></div>`;
  const tile = (esc, label, value, cls = '', sub = '') => `<div class="card iv-tile${cls ? ` iv-tile--${cls}` : ''}"><span>${esc(label)}</span><b>${esc(value)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`;
  /* ------------------------------------------------------------ Движения */

  // Статьи расходов машины: значок (он же — под днями календаря) и короткое название
  const COST = {
    wash: ['🧽', 'Мойка'], insurance: ['🛡', 'Страховка'], repair: ['🔧', 'Ремонт и запчасти'], tax: ['🧾', 'Налог'],
    clean: ['✨', 'Химчистка'], fuel: ['⛽', 'Топливо'], delivery: ['🚕', 'Такси'], loan: ['🏦', 'Кредит за машину'], overtime: ['👷', 'Переработка']
  };
  const EXTRA_ICON = { delivery: '🚚', damage: '💥', wash: '🧽', fuel: '⛽' };
  const iconOf = (x) => (x.type === 'rent' ? '🔑' : x.type === 'sale' ? '🤝' : x.type === 'cost' ? COST[x.cat]?.[0] || '📦' : EXTRA_ICON[x.cat] || '➕');
  /** Статья: у расходов — короткое название; допы сервер называет сам на языке портала */
  const nameOf = (x) => (x.type === 'sale' ? tr('Выкуп машины') : x.type === 'cost' ? tr(COST[x.cat]?.[1] || x.label || x.cat) : x.type === 'damage' ? tr('Клиент оплатил повреждение') : x.label);
  const signed = (n) => (Math.round(n || 0) ? `${n > 0 ? '+' : ''}${money(n)}` : '');
  const cell = (esc, n) => `<b class="iv-n${Math.round(n || 0) < 0 ? ' iv-n--bad' : ''}">${esc(signed(n))}</b>`;
  // «По дням» или «По статьям» — выбор общий для «Финансов» и кабинета
  let view = 'days';
  const viewChips = (esc) => `<div class="chips">${[['days', 'По дням'], ['cats', 'По статьям']].map(([id, label]) => `<button type="button" class="chip" data-iv-view="${id}" aria-pressed="${view === id}">${esc(tr(label))}</button>`).join('')}</div>`;
  function viewClick(target) {
    const el = target.closest('[data-iv-view]');
    if (!el) return false;
    view = el.dataset.ivView;
    return true;
  }

  /** «ремонт оплатил клиент»: целиком или часть */
  const coveredText = (x) => (!(x.covered > 0) ? '' : x.investor ? tr('ещё {sum} оплатил клиент', { sum: money(x.covered) }) : tr('{sum} оплатил клиент', { sum: money(x.covered) }));

  function rentText(x) {
    const when = x.from ? dates(x.from, x.to) : dm(x.day);
    if (x.swap) return x.back ? tr('Клиент пересел на другую машину {when}', { when }) : tr('Клиент пересел на эту машину {when}', { when });
    if (x.back) return tr('Возврат за аренду {when}', { when });
    return x.from ? tr('Аренда {when}', { when }) : tr('Аренда, оплата {when}', { when });
  }

  /** Расходы инвестора одной строкой: «страховка 20 701 ฿, мойка 250 ฿; ремонт и запчасти 3 000 ฿ оплатил клиент» */
  function costsText(rows) {
    const mine = new Map();
    const client = new Map();
    for (const x of rows.flatMap((r) => r.lines)) {
      if (x.type !== 'cost' || !(x.investor || x.covered)) continue;
      const name = nameOf(x).toLowerCase();
      if (x.investor) mine.set(name, (mine.get(name) || 0) - x.investor);
      if (x.covered > 0) client.set(name, (client.get(name) || 0) + x.covered);
    }
    return [[...mine].map(([n, s]) => `${n} ${money(s)}`).join(', '), [...client].map(([n, s]) => tr('{what} {sum} оплатил клиент', { what: n, sum: money(s) })).join(', ')].filter(Boolean).join('; ');
  }

  /** Допы одного дня — одной строкой «➕ Допы: доставка 500 ฿, прочее 2 000 ฿» (по статьям они — каждая своя) */
  function byDay(lines) {
    const out = [];
    for (const x of lines) {
      const last = out[out.length - 1];
      if (x.type === 'extras' && last?.type === 'extras' && last.day === x.day) { last.parts.push(x); last.ours += x.ours; } else out.push(x.type === 'extras' ? { ...x, parts: [x] } : x);
    }
    return out;
  }
  function extrasText(x) {
    const sums = new Map();
    for (const p of x.parts) sums.set(p.label, (sums.get(p.label) || 0) + p.ours);
    if (sums.size === 1) return { icon: iconOf(x), text: x.label };
    return { icon: '➕', text: tr('Допы: {list}', { list: [...sums].map(([n, s]) => `${n.toLowerCase()} ${money(s)}`).join(', ') }) };
  }

  /** Что это: значок и название; аренда в «Финансах» — кнопкой в её карточку */
  const rentHtml = (esc, x, icon = '🔑 ') => (x.cardId ? `<button type="button" class="link iv-deal" data-iv-deal="${x.cardId}">${icon}${esc(rentText(x))}</button>` : `${icon}${esc(rentText(x))}`);
  function whatOf(esc, x) {
    if (x.type === 'extras' && x.parts) { const e = extrasText(x); return `${e.icon} ${esc(e.text)}`; }
    return x.type === 'rent' ? rentHtml(esc, x) : `${iconOf(x)} ${esc(nameOf(x))}`;
  }
  /** Чем закрыт месяц: деньгами или прежним долгом инвестора. «Выплачено» пишем только про деньги */
  const closedBy = (m) => {
    const part = m.status === 'paid' || m.status === 'debt' ? Math.max(0, m.amount - m.left) : 0;
    const offset = Math.min(part, m.offset || 0);
    return { paid: part - offset, offset };
  };
  function closedText(m) {
    const { paid, offset } = closedBy(m);
    if (m.status === 'paid' && (paid < 1 || offset < 1)) return paid >= 1 ? tr('выплачено') : offset >= 1 ? tr('зачтено в счёт долга') : '';
    return [paid >= 1 ? tr('выплачено {sum}', { sum: money(paid) }) : '', offset >= 1 ? tr('в счёт долга {sum}', { sum: money(offset) }) : ''].filter(Boolean).join(' · ');
  }
  /** Пояснение под строкой: сколько заплатил клиент, что именно сделали */
  function noteOf(x, own) {
    if (x.type === 'sale') return tr(own ? 'Аренда по {rent} и расходы по {costs} – ваши, дальше машина компании' : 'Аренда по {rent} и расходы по {costs} – инвестора, дальше машина наша', { rent: fullDate(x.rentTo), costs: fullDate(x.costsTo) });
    if (x.type === 'rent') {
      // Пересадка: оплату делим по дням между прежней и новой машиной; с какой машиной — видят владелец и админ
      if (x.swap) return [tr('{n} из {all} дн. оплаты, {sum}', { n: x.swap.days, all: x.swap.all, sum: money(Math.abs(x.gross)) }), x.swap.other].filter(Boolean).join(' · ');
      if (own) return x.back ? '' : tr('ваши {n} % от {sum}', { n: x.percent, sum: money(x.gross) });
      return [x.back ? tr('вернули клиенту {sum}', { sum: money(-x.gross) }) : tr('клиент заплатил {sum}', { sum: money(x.gross) }), x.bought ? tr('машину уже выкупили – аренда наша') : ''].filter(Boolean).join(' · ');
    }
    // «TAXI» под «Такси» ничего не добавляет
    const text = /^(taxi|fuel|(car )?wash)$/i.test((x.text || '').trim()) ? '' : x.text || '';
    return x.type === 'cost' ? [coveredText(x), text].filter(Boolean).join(' · ') : '';
  }

  /** Статьи машины: аренда, допы, расходы — с датами и суммами */
  function byCat(lines) {
    const groups = new Map();
    for (const x of lines) {
      const id = x.type === 'rent' ? 'rent' : `${x.type}:${x.cat}`;
      const g = groups.get(id) || groups.set(id, { icon: iconOf(x), name: x.type === 'rent' ? '' : nameOf(x), rent: x.type === 'rent', rank: { rent: 0, cost: 2, sale: 3 }[x.type] ?? 1, investor: 0, ours: 0, items: [] }).get(id);
      g.investor += x.investor || 0;
      g.ours += x.ours || 0;
      g.items.push(x);
    }
    return [...groups.values()].sort((a, b) => a.rank - b.rank || Math.abs(b.investor + b.ours) - Math.abs(a.investor + a.ours));
  }

  /** «Минус вычитается из суммы по Ford Everest» — когда общий итог всё равно в плюсе; иначе минус перейдёт дальше */
  function minusText(r, rows) {
    if (r.net >= 0) return '';
    if (r.rule === 'zero') return tr('минус обнуляется');
    const plus = rows.filter((x) => x !== r && x.net > 0);
    if (plus.length && rows.reduce((s, x) => s + x.amount, 0) >= 0) return plus.length === 1 ? tr('минус вычитается из суммы по {car}', { car: plus[0].model }) : tr('минус вычитается из суммы по другим машинам');
    return tr('минус перейдёт на следующий месяц');
  }

  const fullDate = (iso) => `${dm(iso)}.${iso.slice(0, 4)}`;
  const itemText = (x) => (x.type === 'rent' ? `${x.from ? dates(x.from, x.to) : dm(x.day)} · ${money(x.gross)}` : x.monthly ? dayOf(x) : fullDate(x.day));

  /** Движения инвестора: одна колонка — его деньги */
  function ownMoves(esc, r, rows) {
    const total = line(esc, tr('Итого'), money(r.net), { cls: `total iv-line--${tone(r.net)}`, sub: minusText(r, rows) });
    if (!r.lines.length) return `<p class="muted jr-small">${esc(tr('Оплат и расходов в этом периоде нет.'))}</p>${total}`;
    if (view === 'cats') {
      return `${byCat(r.lines).map((g) => `<details class="iv-cat"${g.items.length <= 4 ? ' open' : ''}><summary><span>${g.icon} ${esc(g.rent ? tr('Аренда, ваши {n} %', { n: r.percent }) : g.name)}</span>${cell(esc, g.investor)}</summary>
        <ul>${g.items.map((x) => `<li><span>${esc([itemText(x), coveredText(x)].filter(Boolean).join(' · '))}</span>${cell(esc, x.investor)}</li>`).join('')}</ul></details>`).join('')}${total}`;
    }
    return `${r.lines.map((x) => `<div class="iv-line"><span><i>${esc(dayOf(x))}</i> ${whatOf(esc, x)}${noteOf(x, true) ? `<small>${esc(noteOf(x, true))}</small>` : ''}</span>${cell(esc, x.investor)}</div>`).join('')}${total}`;
  }

  /** Движения для владельца и админа: две колонки «Инвестору» и «Нам» */
  function bothMoves(esc, r, rows, totalLabel) {
    const foot = `<tr><td></td><td>${esc(totalLabel)}${minusText(r, rows) ? `<small>${esc(minusText(r, rows))}</small>` : ''}</td>
      <td class="iv-n--${tone(r.net)}">${esc(money(r.net))}</td><td class="iv-n--${tone(r.ours)}">${esc(money(r.ours))}</td></tr>`;
    const row = (x, first, what, note, cls = '') => `<tr${cls ? ` class="${cls}"` : ''}><td>${esc(first)}</td><td>${what}${note ? `<small>${esc(note)}</small>` : ''}</td><td>${cell(esc, x.investor)}</td><td>${cell(esc, x.ours)}</td></tr>`;
    const body = view === 'cats'
      ? byCat(r.lines).map((g) => row(g, '', `<strong>${g.icon} ${esc(g.rent ? tr('Аренда') : g.name)}</strong>`, '', 'iv-table__cat')
        + g.items.map((x) => row(x, dayOf(x), x.type === 'rent' ? rentHtml(esc, x, '') : '', noteOf(x, false), 'iv-table__item')).join('')).join('')
      : byDay(r.lines).map((x) => row(x, dayOf(x), whatOf(esc, x), noteOf(x, false))).join('');
    if (!body) return `<p class="muted jr-small">${esc(tr('Оплат и расходов в этом периоде нет.'))}</p>`;
    return `<table class="iv-table"><thead><tr><th>${esc(tr('Дата'))}</th><th>${esc(tr('Что'))}</th><th>${esc(tr('Инвестору'))}</th><th>${esc(tr('Нам'))}</th></tr></thead><tbody>${body}</tbody><tfoot>${foot}</tfoot></table>`;
  }

  /* ------------------------------------------------------------ Календарь */

  const KIND = { rent: ['🔑', 'Аренда'], booking: ['📅', 'Бронь'], service: ['🔧', 'Ремонт'] };
  const RANK = { rent: 0, booking: 1, service: 2 };
  const dayNo = (iso) => Number(iso.slice(8, 10));

  /**
   * Календарь машины: месяц — одна строка на ширину карточки (без прокрутки вбок). Зелёное — свободна, полосы — аренды, брони
   * и ремонты, под днями — значки расходов (marks: { day, icon, ours, title }). Широкой карточке — все числа и полные даты,
   * узкой (телефон) — числа через пять дней и короткие подписи: какие показать, решает ширина самого календаря (staff.css).
   */
  function calendar(esc, { spans, marks, from, to, noData = null, why = tr('нет данных') }) {
    const today = todayIso();
    const months = [];
    for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = shift(m, 1)) months.push(m);
    return `<div class="iv-cal">${months.map((m) => {
      const n = dayNo(lastDay(m));
      const first = `${m}-01`;
      const last = lastDay(m);
      const x = (d) => `${((d * 100) / n).toFixed(3)}%`;
      const head = Array.from({ length: n }, (_, i) => {
        const iso = `${m}-${String(i + 1).padStart(2, '0')}`;
        const cls = [[0, 6].includes(new Date(`${iso}T00:00:00Z`).getUTCDay()) ? 'is-off' : '', iso === today ? 'is-now' : '', (i + 1) % 5 && i ? 'is-odd' : '', iso < from || iso > to ? 'is-out' : ''].filter(Boolean).join(' ');
        return `<i${cls ? ` class="${cls}"` : ''}>${i + 1}</i>`;
      }).join('');
      const blank = !noData || first > noData ? '' : (() => {
        const b = noData < last ? dayNo(noData) : n;
        return `<span class="iv-bar iv-bar--none" style="left:0;width:${x(b)}" title="${esc(why)}">${b >= 6 ? esc(why) : ''}</span>`;
      })();
      const mine = spans.filter((s) => s.from <= last && s.to >= first && s.from <= to && s.to >= from).sort((a, b) => RANK[a.kind] - RANK[b.kind] || a.from.localeCompare(b.from));
      const bars = mine.map((s, i) => {
        const cutL = s.from < first;
        const cutR = s.to > last;
        let a = cutL ? 0 : dayNo(s.from) - 1;
        let b = cutR ? n : dayNo(s.to);
        // В один день вернули и выдали снова — день делится пополам
        if (!cutR && mine.some((y) => y !== s && y.kind !== 'service' && y.from === s.to && y.to > s.from)) b -= 0.5;
        if (!cutL && mine.some((y) => y !== s && y.kind !== 'service' && y.to === s.from && y.from < s.to)) a += 0.5;
        if (b <= a) b = a + 0.5;
        // Бронь или ремонт поверх аренды — узкой полосой снизу, чтобы было видно и то и другое
        const low = mine.slice(0, i).some((y) => y.kind !== s.kind && y.from < s.to && y.to > s.from);
        const days = b - a;
        const range = dates(s.from, s.to);
        const short = cutL && cutR ? '' : cutL || cutR ? tr('до {date}', { date: dm(s.to) }) : `${dayNo(s.from)}–${dayNo(s.to)}`;
        const long = days >= 6 ? `${KIND[s.kind][0]} ${range}` : days >= (cutL || cutR ? 4 : 2.5) ? short : '';
        const past = s.kind === 'rent' && !s.active && s.to < today;
        const title = `${tr(KIND[s.kind][1])} ${range}${s.overdue ? ` · ${tr('не вернули в срок')}` : ''}`;
        const cls = `iv-bar iv-bar--${s.kind}${past ? ' iv-bar--past' : ''}${s.overdue ? ' iv-bar--late' : ''}${low ? ' iv-bar--low' : ''}${cutL ? ' iv-bar--l' : ''}${cutR ? ' iv-bar--r' : ''}`;
        const box = `style="left:${x(a)};width:${x(days)}" title="${esc(title)}"`;
        const text = low ? '' : `<span class="iv-bar__w">${esc(long)}</span><span class="iv-bar__n">${esc(days >= 5 ? short : '')}</span>`;
        return s.id ? `<button type="button" class="${cls}" ${box} aria-label="${esc(title)}" data-iv-deal="${s.id}">${text}</button>` : `<span class="${cls}" ${box}>${text}</span>`;
      }).join('');
      // Значки соседних дней не наезжают друг на друга: не помещается — строкой ниже (на телефоне значок шире дня)
      const days = new Map();
      for (const k of marks.filter((y) => y.day.slice(0, 7) === m).sort((p, q) => p.day.localeCompare(q.day) || p.ours - q.ours)) {
        const list = days.get(k.day) || days.set(k.day, []).get(k.day);
        const same = list.find((y) => y.icon === k.icon && y.ours === k.ours);
        if (same) same.title += `, ${k.title}`; else list.push({ ...k });
      }
      const rows = [];
      const icons = [...days].map(([iso, list]) => {
        const half = (list.length * 1.7) / 2;
        const mid = Math.min(Math.max(dayNo(iso) - 0.5, half), n - half);
        let row = rows.findIndex((end) => end <= mid - half + 0.01);
        if (row < 0) { row = rows.length; rows.push(0); }
        rows[row] = mid + half;
        return `<span style="left:${x(mid)};top:${row * 20}px">${list.map((k) => `<span${k.ours ? ' class="is-ours"' : ''} title="${esc(k.title)}">${k.icon}</span>`).join('')}</span>`;
      }).join('');
      return `<div class="iv-cal__m">${months.length > 1 ? `<b>${esc(cap(monthOf(m, m.slice(0, 4) !== today.slice(0, 4))))}</b>` : ''}
        <div class="iv-cal__d" style="grid-template-columns:repeat(${n},minmax(0,1fr))" aria-hidden="true">${head}</div>
        <div class="iv-cal__b">${m === today.slice(0, 7) ? `<em style="left:${x(dayNo(today) - 0.5)}"></em>` : ''}${blank}${bars}</div>
        ${icons ? `<div class="iv-cal__i" style="height:${rows.length * 20}px">${icons}</div>` : ''}</div>`;
    }).join('')}</div>`;
  }

  const markOf = (x, ours) => ({ day: x.day, icon: iconOf({ type: 'cost', cat: x.cat }), ours, title: `${dayOf(x)} ${nameOf({ type: 'cost', cat: x.cat, label: x.label })} ${money(x.sum)}` });
  const marksOf = (r) => r.lines.filter((x) => x.type === 'cost').map((x) => markOf({ ...x, sum: x.covered - x.investor || -x.ours }, !(x.investor || x.covered)));

  /** Что значат цвета и значки: только те расходы, что есть на экране */
  function legend(esc, marks) {
    const names = new Map();
    for (const k of marks) if (!names.has(k.icon)) names.set(k.icon, { ours: k.ours, name: k.name });
    const item = ([icon, x]) => `<span${x.ours ? ' class="is-ours"' : ''}>${icon} ${esc(x.name)}</span>`;
    const list = [...names].sort((a, b) => a[1].ours - b[1].ours).map(item).join('');
    return `<p class="iv-legend"><span><i class="is-free"></i>${esc(tr('свободна'))}</span><span><i class="is-rent"></i>${esc(tr('аренда'))}</span><span><i class="is-booking"></i>${esc(tr('бронь'))}</span><span><i class="is-service"></i>${esc(tr('ремонт'))}</span>${list}</p>`;
  }
  const legendOf = (esc, rows) => legend(esc, rows.flatMap((r) => r.lines).filter((x) => x.type === 'cost').map((x) => ({ icon: iconOf(x), ours: !(x.investor || x.covered), name: nameOf(x).toLowerCase() })));

  /** «в аренде 9 из 31 дня · сейчас до 05.01 · бронь с 26.12» */
  function useText(r, open) {
    const n = open ? r.now : null;
    return [r.days ? tr('в аренде {days}', { days: daysOf(r.rentedDays, r.days) }) : tr('дат аренд за это время в портале нет'),
      n?.kind === 'rent' ? (n.until ? tr('сейчас до {date}', { date: dm(n.until) }) : tr('сейчас в аренде')) : n?.kind === 'service' ? tr('сейчас в ремонте') : '',
      n?.booking ? tr('бронь с {date}', { date: dm(n.booking.from) }) : '', r.sold ? tr('продана') : ''].filter(Boolean).join(' · ');
  }

  /** Аренда есть в календаре, а денег в этом периоде нет — заплатили в другом месяце */
  function paidOther(r) {
    const near = (x, s) => x.from && Math.abs(Date.parse(x.from) - Date.parse(s.from)) <= 86400000;
    const list = r.spans.filter((s) => s.kind === 'rent' && !r.lines.some((x) => x.type === 'rent' && near(x, s)));
    // Началась до последней сверки — оплата в неё и вошла
    const settled = (s) => Boolean(r.closed) && s.from < r.closed;
    const text = (label, some) => (some.length ? tr(label, { list: some.map((s) => dates(s.from, s.to)).join(', ') }) : '');
    return [text('Оплата вошла в последнюю сверку: {list}', list.filter(settled)), text('Оплата в другом месяце: {list}', list.filter((s) => !settled(s)))].filter(Boolean).join(' · ');
  }

  const dayName = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(locale(), { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const fullDayName = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).replace(/\s*г\.$/, '');
  /** «последняя сверка 14 декабря 2026»; сверки не было — «расчёт с 15 ноября», когда начали не с 1-го числа или ещё не начали */
  const startText = (p) => (p.upcoming ? tr('расчёт с {date}', { date: fullDayName(p.start) }) : p.checked ? tr('последняя сверка {date}', { date: fullDayName(p.checked) }) : p.start && p.start.slice(8) !== '01' ? tr('расчёт с {date}', { date: p.start.slice(0, 4) === todayIso().slice(0, 4) ? dayName(p.start) : fullDayName(p.start) }) : '');
  /** Период захватывает и время до начала расчётов */
  const mixedTip = (esc, start) => `<p class="cab-tip">${esc(tr('В этот период входит и время до {date} — оно только для сравнения, в задолженность не входит.', { date: dayName(start) }))}</p>`;
  /** Была сверка — раньше неё ничего не показываем: всё уже в её остатке */
  const closedTip = (esc, start) => `<p class="cab-tip">${esc(tr('Последняя сверка — {date}. Аренда и расходы до этого дня в неё вошли, поэтому здесь их нет.', { date: fullDayName(start) }))}</p>`;

  const dayBefore = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  /** Машина за период: календарь и движения. own — глазами инвестора, иначе — «Инвестору» и «Нам» */
  function carCard(esc, r, { own, rows, period, totalLabel = '' }) {
    const other = paidOther(r);
    return `<article class="iv-car${own ? ' card' : ''}">
      <header><h4>${TYPE_ICON[r.type] || ''} ${esc(r.model)} <span class="car__plate">#${esc(r.plate)}</span></h4><p class="muted jr-small">${esc(useText(r, period.open))}</p></header>
      ${calendar(esc, { spans: r.spans, marks: marksOf(r), from: r.from || period.from, to: period.to, ...(r.closed ? { noData: dayBefore(r.closed), why: tr('до последней сверки') } : { noData: r.noData }) })}
      ${other ? `<p class="muted jr-small">${esc(other)}</p>` : ''}
      ${own ? ownMoves(esc, r, rows) : bothMoves(esc, r, rows, totalLabel)}
    </article>`;
  }

  const NOW_STATUS = { rent: 'в аренде', reserve: 'забронирована', service: 'в ремонте', free: 'свободна' };
  /** Расчёты ещё не начались: дата и машины с их состоянием, без денег */
  function upcomingBody(esc, d) {
    const row = (v) => {
      const until = v.until && v.status !== 'free' ? ` ${tr('до {date}', { date: dm(String(v.until).slice(0, 10)) })}` : '';
      return `<li><span>${TYPE_ICON[v.type] || ''} ${esc(v.model)} <span class="car__plate">#${esc(v.plate)}</span></span><b>${esc(tr(NOW_STATUS[v.status] || 'свободна') + until)}</b></li>`;
    };
    return `<p class="cab-tip">${esc(tr('Расчёт начнётся {date}. С этого дня здесь появятся аренды, расходы и ваша сумма за месяц.', { date: fullDayName(d.investor.start) }))}</p>
      <section class="card iv-card iv-soon"><h4>${esc(tr('Ваши машины'))}</h4><ul>${d.fleet.map(row).join('')}</ul></section>`;
  }

  /** Остаток на день сверки: инвестор был должен компании, она ему или никто никому */
  const zeroLine = (esc, start) => line(esc, tr('Сверка {date}: остаток', { date: fullDayName(start) }), money(0));
  const openingLine = (esc, sum, start, checked) => (!sum ? (checked ? zeroLine(esc, start) : '') : line(esc, sum < 0 ? tr('Долг инвестора компании до {date}', { date: fullDayName(start) }) : tr('Долг компании инвестору до {date}', { date: fullDayName(start) }), money(Math.abs(sum)), { cls: sum < 0 ? 'bad' : '' }));
  const dmy = (iso) => (iso ? `${dm(iso)}.${iso.slice(0, 4)}` : '');
  /** Откуда запись о выплате (владельцу и админу): где её нашли или кто внёс */
  const ORIGIN = { expense: 'Расход портала №{id} от {date}', cashbook: 'Касса Автопроката, {date}', accountant: 'Таблица бухгалтера за {date}', fin: 'Финансовая группа, {date}', group: 'Рабочая группа, {date}', hand: 'Записали кнопкой {date}', check: 'Список владельца, сверка {date}' };
  const originOf = (list) => (list || []).map((o) => `${tr(ORIGIN[o.kind], { id: o.id, date: dmy(o.day) })}${o.by ? ` (${o.by})` : ''}${o.text ? `: ${o.text}` : ''}`).join('; ');
  const payoutList = (esc, payouts, full) => (payouts.length ? `<ul class="cab-payouts iv-pays">${payouts.map((p) => `<li><b>${esc(money(p.amount))}</b> · ${esc(dmy(p.date))}${p.method ? ` · ${esc(p.method)}` : ''}${p.note ? ` · ${esc(p.note)}` : ''}
      ${p.from?.length ? `<small class="muted">${esc(originOf(p.from))}</small>` : ''}
      ${full ? `<button type="button" class="link cab-danger" data-iv-paydel="${p.id}">${esc(tr('Удалить'))}</button>` : ''}</li>`).join('')}</ul>`
    : `<p class="cab-muted">${esc(tr('Выплат пока не было.'))}</p>`);

  /** Форма «Записать выплату» в «Финансах» (владелец, админ) */
  function makePayouts(ctx, reload) {
    const { api, esc } = ctx;
    const st = { id: null, form: {}, same: null, sameFor: '', msg: null, busy: false };
    const formKey = () => `${st.form.amount}|${st.form.date}`;
    const read = () => {
      const form = document.querySelector('[data-iv-pay]');
      if (form && Number(form.dataset.ivPay) === st.id) st.form = Object.fromEntries(new FormData(form));
    };
    function open(id, amount) {
      st.id = st.id === id ? null : id;
      Object.assign(st, { form: { amount: amount > 0 ? String(amount) : '', date: todayIso(), method: '', note: '' }, same: null, msg: null });
    }
    function form(id) {
      if (st.msg && st.msg.id === id && st.id !== id) return `<p class="cab-msg cab-msg--ok" role="status">${esc(st.msg.text)}</p>`;
      if (st.id !== id) return '';
      const v = st.form;
      const field = (name, label, extra) => `<label class="field"><span>${esc(label)}</span><input class="search" name="${name}" value="${esc(v[name] || '')}" ${extra}></label>`;
      return `<form class="cab-pay iv-pay" data-iv-pay="${id}" novalidate>
        <div class="cab-pay__grid">
          ${field('amount', tr('Сумма, ฿'), 'inputmode="numeric" required')}${field('date', tr('Дата'), 'type="date"')}
          ${field('method', tr('Способ'), `maxlength="60" placeholder="${esc(tr('наличные, перевод'))}"`)}${field('note', tr('Комментарий'), 'maxlength="300"')}
        </div>
        ${st.same ? `<p class="cab-msg cab-msg--error" role="alert">${esc(tr('Похоже, эта выплата уже записана по записи бухгалтера: {sum}, {date}. Записать ещё одну?', { sum: money(st.same.amount), date: dm(st.same.date) }))}</p>` : ''}
        ${st.msg?.id === id ? `<p class="cab-msg cab-msg--error" role="alert">${esc(st.msg.text)}</p>` : ''}
        <div class="cab-actions"><button type="submit" class="btn btn--primary btn--small"${st.busy ? ' disabled' : ''}>${esc(st.same ? tr('Да, это ещё одна') : tr('Записать выплату'))}</button>
          <button type="button" class="btn btn--small" data-iv-pay-close>${esc(tr('Отмена'))}</button></div>
        <p class="muted jr-small">${esc(tr('Выплату, которую внесёт бухгалтер, Аналитик запишет сам — второй раз она не посчитается.'))}</p>
      </form>`;
    }
    async function save(el) {
      read();
      const id = Number(el.dataset.ivPay);
      st.busy = true;
      st.msg = null;
      try {
        const r = await api('/investor/payout', { body: { staffId: id, ...st.form, force: Boolean(st.same) && st.sameFor === formKey() } });
        // «Да, это ещё одна» — только про эту сумму и дату: изменили — проверяем заново
        if (r.ok === false) { st.same = r.same; st.sameFor = formKey(); }
        else { st.id = null; st.same = null; st.msg = { id, text: tr('Выплата записана.') }; }
      } catch (err) {
        st.msg = { id, text: err.code === 'bad_amount' ? tr('Укажите сумму числом.') : err.code === 'day_closed' ? tr('Этот день уже в закрытой сверке. Запишите выплату более поздним днём.') : tr('Не удалось записать выплату. Проверьте связь и попробуйте ещё раз.') };
      }
      st.busy = false;
      await reload();
    }
    async function remove(id) {
      if (!window.confirm(tr('Удалить эту выплату? Сумма вернётся в задолженность.'))) return;
      try { await api('/investor/payout/delete', { body: { id } }); } catch { /* ниже — перечитаем */ }
      await reload();
    }
    function onClick(target) {
      if (target.closest('[data-iv-pay-close]')) { st.id = null; ctx.rerender(); return true; }
      const go = target.closest('[data-iv-pay-open]');
      if (go) { open(Number(go.dataset.ivPayOpen), Number(go.dataset.amount) || 0); ctx.rerender(); return true; }
      const del = target.closest('[data-iv-paydel]');
      if (del) { remove(Number(del.dataset.ivPaydel)); return true; }
      return false;
    }
    function onSubmit(target) {
      const el = target.closest('[data-iv-pay]');
      if (!el) return false;
      if (!st.busy) save(el);
      return true;
    }
    return { form, read, onClick, onSubmit };
  }

  /* ------------------------------------------------------------ Закрытые сверки */

  /** Список закрытых сверок: остаток, Excel и вкладка — такие, какими были в день закрытия. boss — ещё кто закрыл и «Отменить» */
  function closedList(esc, list, boss = false) {
    if (!list?.length) return '';
    return `<section class="iv-closed"><h4>🔒 ${esc(tr('Закрытые сверки'))}</h4><ul>${list.map((c) => `<li>
      <span><b>${esc(tr('по {date}', { date: dmy(c.day) }))}</b> <small>${esc(c.settle === 'paid' ? tr('рассчитались: {sum}', { sum: money(Math.abs(c.balance)) }) : !c.balance ? tr('остаток – ноль') : tr(c.balance < 0 ? 'инвестор должен {sum}' : 'компания должна {sum}', { sum: money(Math.abs(c.balance)) }))}${boss && c.by ? ` · ${esc(c.by)}` : ''}</small></span>
      <span class="iv-actions iv-files"><button type="button" class="btn btn--small" data-iv-closing="${c.id}" aria-label="${esc(`Excel: ${dmy(c.day)}`)}">⬇ Excel</button>
      ${c.sheet ? `<a class="btn btn--small" href="${esc(c.sheet)}" target="_blank" rel="noopener">📊 ${esc(tr('Вкладка'))}</a>` : ''}
      ${boss && c.last ? `<button type="button" class="btn btn--small" data-iv-closing-undo="${c.id}">↩ ${esc(tr('Отменить'))}</button>` : ''}</span>
      ${boss && c.drift ? `<small class="iv-warn">${esc(tr('После закрытия записи за эти дни изменились на {sum}. В остаток это не вошло: отмените сверку и закройте снова или оставьте как есть.', { sum: money(c.drift) }))}</small>` : ''}</li>`).join('')}</ul></section>`;
  }

  /** «Закрыть сверку»: день уже стоит, итог виден сразу, дальше — одна кнопка */
  function makeClosings(ctx, reload) {
    const { api, esc } = ctx;
    const st = { id: null, day: '', settle: 'carry', data: null, error: null, busy: false, seq: 0 };
    const WHY = { day_not_over: 'Этот день ещё не закончился: деньги за него могут прийти.', day_closed: 'Этот день уже в закрытой сверке.', bad_day: 'Укажите день.', rent_over: 'Аренды засчитано больше договора.', not_last: 'Отменить можно только последнюю сверку.' };
    const why = (err) => tr(WHY[err.code] || 'Не получилось. Проверьте связь и попробуйте ещё раз.');
    const isOpen = (id) => st.id === id;
    /** Конец прошлого месяца, а если сверка уже позже — вчера */
    function usualDay(start) {
      const now = todayIso();
      const month = new Date(Date.parse(`${now.slice(0, 7)}-01T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
      const yesterday = new Date(Date.parse(`${now}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
      return month >= start ? month : yesterday;
    }
    async function look() {
      const seq = ++st.seq;
      st.data = null; st.error = null;
      ctx.rerender();
      try {
        const r = await api(`/finance/investors/closing/preview?${new URLSearchParams({ id: st.id, day: st.day })}`);
        if (seq === st.seq) st.data = r;
      } catch (err) { if (seq === st.seq) st.error = why(err); }
      if (seq === st.seq) ctx.rerender();
    }
    function read() {
      const el = document.querySelector('[data-iv-close]');
      if (!el || Number(el.dataset.ivClose) !== st.id) return;
      st.settle = el.elements.settle?.value || st.settle;
      const day = el.elements.day.value;
      if (day && day !== st.day) { st.day = day; setTimeout(look, 0); }
    }
    function form(p) {
      if (st.id !== p.id) return '';
      const d = st.data;
      const how = (id, label) => `<label class="iv-radio"><input type="radio" name="settle" value="${id}"${st.settle === id ? ' checked' : ''}> <span>${esc(label)}</span></label>`;
      const sum = d ? money(Math.abs(d.balance)) : '';
      return `<form class="cab-pay iv-pay" data-iv-close="${p.id}" novalidate>
        <label class="field"><span>${esc(tr('Последний день сверки'))}</span><input class="search" type="date" name="day" value="${esc(st.day)}" max="${esc(todayIso())}" required></label>
        ${st.error ? `<p class="cab-msg cab-msg--error" role="alert">${esc(st.error)}</p>` : !d ? `<p class="muted jr-small" role="status">${esc(tr('Считаем…'))}</p>` : `<div class="iv-left" role="status">
          ${line(esc, tr('Остаток на {date}', { date: dmy(d.from) }), money(d.opening))}
          ${line(esc, tr('Доля от аренды'), money(d.share))}${line(esc, tr('Расходы инвестора'), minus(d.costs))}
          ${d.sale ? line(esc, tr('Выкуп машины'), money(d.sale)) : ''}${d.paid ? line(esc, tr('Выплачено'), money(-d.paid)) : ''}
          ${line(esc, tr(d.balance < 0 ? 'Инвестор должен компании' : 'Компания должна инвестору'), sum, { cls: d.balance < 0 ? 'bad' : 'debt' })}</div>
          ${d.excess.length ? `<div class="cab-msg cab-msg--error"><b>${esc(tr('Аренды засчитано больше, чем в договоре:'))}</b><ul>${d.excess.map((x) => `<li>${esc(`${x.model} ${x.plate}, ${dmy(x.from)} – ${dmy(x.to)}: +${money(x.thb)}`)}</li>`).join('')}</ul>${esc(tr('Проверьте эти аренды. Если всё верно, закройте как есть.'))}</div>` : ''}
          ${d.balance ? `<div class="iv-radios">${how('carry', tr('Перенести {sum} в следующую сверку', { sum }))}${how('paid', tr(d.balance < 0 ? 'Инвестор отдал {sum}, остаток – ноль' : 'Отдали инвестору {sum}, остаток – ноль', { sum }))}</div>` : ''}`}
        <div class="cab-actions"><button type="submit" class="btn btn--primary btn--small"${!d || st.busy ? ' disabled' : ''}>🔒 ${esc(tr(d?.excess.length ? 'Закрыть как есть' : 'Закрыть сверку'))}</button>
          <button type="button" class="btn btn--small" data-iv-close-cancel>${esc(tr('Отмена'))}</button></div>
        <p class="muted jr-small">${esc(tr('Отчёт и Excel за этот период сохранятся и больше не изменятся, в Google-таблице появится вкладка. Дальше счёт идёт с этого остатка.'))}</p>
      </form>`;
    }
    async function save() {
      read();
      st.busy = true;
      ctx.rerender();
      try {
        await api('/finance/investors/closing', { body: { id: st.id, day: st.day, settle: st.settle, force: Boolean(st.data?.excess.length) } });
        st.id = null;
      } catch (err) { st.error = why(err); }
      st.busy = false;
      await reload();
    }
    async function undo(id) {
      if (!window.confirm(tr('Отменить эту сверку? Остаток и расчёт станут такими, как до неё.'))) return;
      try { await api('/finance/investors/closing/undo', { body: { id } }); } catch (err) { window.alert(why(err)); }
      await reload();
    }
    function onClick(target) {
      if (target.closest('[data-iv-close-cancel]')) { st.id = null; ctx.rerender(); return true; }
      const open = target.closest('[data-iv-close-open]');
      if (open) {
        const id = Number(open.dataset.ivCloseOpen);
        if (st.id === id) { st.id = null; ctx.rerender(); return true; }
        Object.assign(st, { id, day: usualDay(open.dataset.start), settle: 'carry' });
        look();
        return true;
      }
      const file = target.closest('[data-iv-closing]');
      if (file) { ctx.openFile(`/finance/investors/closing?id=${file.dataset.ivClosing}`); return true; }
      const back = target.closest('[data-iv-closing-undo]');
      if (back) { undo(Number(back.dataset.ivClosingUndo)); return true; }
      return false;
    }
    function onSubmit(target) {
      if (!target.closest('[data-iv-close]')) return false;
      if (!st.busy && st.data) save();
      return true;
    }
    // Поменяли день — итог пересчитывается сам
    document.addEventListener('change', (e) => { if (e.target.closest?.('[data-iv-close]')) read(); });
    return { form, read, isOpen, onClick, onSubmit };
  }

  /* ------------------------------------------------------------ Кабинет */

  function create(ctx) {
    const { api, esc } = ctx;
    const st = { data: null, failed: null, staff: null };
    const period = makePeriod('cab', ['month', 'quarter', 'year', 'own'], () => load());

    async function load(staff = st.staff) {
      st.staff = staff || null;
      try {
        const params = new URLSearchParams({ lang: ctx.lang(), ...period.params() });
        if (st.staff) params.set('staff', st.staff);
        st.data = await api(`/investor?${params}`);
        st.failed = null;
      } catch (err) {
        st.failed = err.code === 'no_cabinet' ? tr('Кабинет инвестора ещё не настроен. Обратитесь к админу.') : tr('Не удалось загрузить кабинет. Проверьте связь и нажмите «Обновить».');
      }
      ctx.rerender();
    }

    function render() {
      keepFocus();
      period.read();
      if (st.failed) return `<div class="inv"><div class="card empty">${esc(st.failed)}</div></div>`;
      const d = st.data;
      if (!d) return `<div class="inv"><div class="card empty">${esc(tr('Загружаем…'))}</div></div>`;
      const t = d.totals;
      const open = d.period.open;
      return `<div class="inv">
        ${d.preview ? `<div class="cab-preview" role="status"><span>👁 ${esc(tr('Глазами инвестора: {name}', { name: d.investor.name }))}</span>
          <button type="button" class="btn btn--small" data-inv-close>✕ ${esc(ctx.backTo?.() === 'finance' ? tr('В «Финансы»') : tr('Закрыть'))}</button></div>` : ''}
        <header class="iv-head"><h2>📈 ${esc(d.investor.name)}</h2><p class="muted">${esc([tr('{n} % от аренды', { n: d.investor.percent }), startText({ ...d.investor, upcoming: d.upcoming })].filter(Boolean).join(' · '))}</p>
          ${d.upcoming ? '' : `<div class="iv-actions iv-files">${d.sheet ? `<a class="btn btn--small" href="${esc(d.sheet)}" target="_blank" rel="noopener">📊 ${esc(tr('Гугл-таблица'))}</a>` : ''}
            <button type="button" class="btn btn--small" data-inv-excel>⬇ ${esc(tr('Скачать Excel'))}</button></div>`}</header>
        ${d.upcoming ? `${upcomingBody(esc, d)}</div>` : `${period.html(esc, d.period, d.first)}
        <div class="iv-tiles">
          ${tile(esc, tr('Аренда'), money(t.rent))}
          ${tile(esc, new Set(d.rows.map((r) => r.percent)).size === 1 ? tr('Ваши {n} %', { n: d.rows[0].percent }) : tr('Ваша доля'), money(t.share))}
          ${tile(esc, tr('Ваши расходы'), minus(t.costs), t.costs > 0 ? 'bad' : '')}
          ${t.sale ? tile(esc, tr('Выкуп машины'), money(t.sale)) : ''}
          ${tile(esc, open ? tr('Ожидается') : tr('По расчёту'), money(t.amount), t.amount < 0 ? 'main-bad' : 'main')}
        </div>
        ${d.rows.length ? `<div class="iv-bar-row">${viewChips(esc)}${legendOf(esc, d.rows)}</div><div class="iv-cars">${d.rows.map((r) => carCard(esc, r, { own: true, rows: d.rows, period: d.period })).join('')}</div>` : `<div class="card empty">${esc(tr('Машины ещё не закреплены.'))}</div>`}
        ${closedList(esc, d.closings)}
        ${past(d)}
      </div>`}`;
    }

    /** Прошлые месяцы — «по расчёту»; выплаты — когда они есть */
    function past(d) {
      const months = d.months.filter((m) => m.status !== 'open');
      const settled = d.money.opening || d.investor.checked;
      if (!months.length && !d.payouts.length && !settled) return '';
      const rows = months.map((m) => line(esc, tr('{month}, по расчёту', { month: cap(monthOf(m.month)) }), money(m.amount), {
        cls: m.amount < 0 ? 'bad' : '',
        sub: [m.sale ? tr('вместе с выкупом машины {sum}', { sum: money(m.sale) }) : '', closedText(m)].filter(Boolean).join(' · ')
      })).join('');
      return `<section class="card iv-card">${rows ? `<h4>${esc(tr('Прошлые месяцы'))}</h4>${rows}` : ''}
        ${d.payouts.length || settled ? `<h4>💸 ${esc(tr('Выплаты'))}</h4>${openingLine(esc, d.money.opening, d.investor.start, d.investor.checked)}${d.payouts.length ? line(esc, tr('Выплачено за всё время'), money(d.money.paid)) + payoutList(esc, d.payouts, false) : ''}` : ''}
        ${months.some((m) => m.status === 'debt') ? `<p class="muted jr-small">${esc(tr('Выплаты сверяются.'))}</p>` : ''}</section>`;
    }

    function onClick(event) {
      const el = event.target;
      if (el.closest('[data-inv-close]')) { ctx.closePreview(); return true; }
      const closing = el.closest('[data-iv-closing]');
      if (closing) { ctx.openFile(`/finance/investors/closing?id=${closing.dataset.ivClosing}`); return true; }
      // Свой отчёт целиком: с последней сверки по конец этого месяца
      if (el.closest('[data-inv-excel]')) { const p = st.data.investor; ctx.openFile(`/finance/investors/excel?id=${p.id}.${p.start}.${lastDay(todayIso().slice(0, 7))}`); return true; }
      if (viewClick(el)) { ctx.rerender(); return true; }
      return period.onClick(el);
    }
    function onSubmit(event) {
      const hit = event.target.closest?.('[data-ivp-own]');
      if (!hit) return false;
      event.preventDefault();
      return period.onSubmit(hit);
    }
    const canRefresh = () => !document.activeElement?.closest?.('.inv input, .inv form');
    return { load, render, onClick, onSubmit, canRefresh, reset: () => { st.data = null; period.reset(); } };
  }

  /* ------------------------------------------------------------ «Финансы» → «📈 Инвесторы» */

  function finance(ctx) {
    const { api, esc } = ctx;
    // paid — у кого раскрыт список выплат; file — за какой период скачивать: 'all' — всё время, 'shown' — что на экране
    const st = { data: null, failed: false, loading: false, open: new Set(), paid: new Set(), file: 'all', link: null, seq: 0 };
    const period = makePeriod('fin', ['month', 'quarter', 'year', 'all', 'own'], () => load());
    const pay = makePayouts(ctx, () => load());
    const close = makeClosings(ctx, () => load());

    /** Excel: все инвесторы — для нас, один — файл, который можно отправить ему. Начало «всего времени» знает сервер */
    const wholeFile = () => st.file === 'all' || period.mode() === 'all';
    const excel = (id) => {
      const { from, to } = wholeFile() ? { from: '2000-01-01', to: lastDay(todayIso().slice(0, 7)) } : st.data.period;
      ctx.openFile(`/finance/investors/excel?id=${id}.${from}.${to}`);
    };
    const SHEET_WHY = { no_sheet: 'Таблица ещё не подключена: вставьте ссылку на неё.', no_robot: 'Робот портала для Google-таблиц не настроен («Настройки» → «Связь»).', no_access: 'Роботу не открыт доступ: в таблице «Поделиться» → адрес робота → «Редактор».', not_found: 'Таблица не найдена: проверьте ссылку.', mixed: 'В этом файле есть листы других инвесторов. Подключите пустую таблицу.', failed: 'Не получилось обновить таблицу. Попробуйте ещё раз.' };
    /** Обновить все таблицы; link — подключить: id — своя у инвестора, без id — общая */
    async function refreshSheet(link, id) {
      st.sheetBusy = true; st.sheetNote = null;
      ctx.rerender();
      try {
        const r = await api('/finance/investors/sheet', { body: link ? { link, ...(id ? { id } : {}) } : {} });
        if (st.data) { st.data.sheet = r.sheet; st.data.sheets = r.sheets; }
        st.sheetNote = r.ok ? { ok: true, text: link ? tr('Таблица подключена.') : tr('Таблицы обновлены.') } : { text: tr(SHEET_WHY[r.error] || SHEET_WHY.failed) };
        if (link) st.link = null;
      } catch (err) {
        st.sheetNote = { text: tr({ bad_link: 'Это не ссылка на Google-таблицу.', sheet_taken: 'Эта таблица уже подключена. Нужен отдельный файл.' }[err.code] || SHEET_WHY.failed) };
      }
      st.sheetBusy = false;
      ctx.rerender();
    }
    const linkFields = (label) => `<label>${label} <input class="search" type="url" name="link" placeholder="https://docs.google.com/spreadsheets/…" required></label>
          <button type="submit" class="btn btn--small"${st.sheetBusy ? ' disabled' : ''}>${esc(st.sheetBusy ? tr('Обновляем…') : tr('Подключить'))}</button>`;
    /** Строка инвестора: его Excel и его гугл-таблица (отдельный файл, всегда за всё время) */
    function personFiles(d, p) {
      const g = d.sheets?.[p.id] || {};
      const open = st.link === p.id && !g.link;
      return `<li><b>${esc(p.name)}</b>
        <span class="iv-actions iv-files"><button type="button" class="btn btn--small btn--primary" data-iv-excel="${p.id}" aria-label="${esc(`Excel: ${p.name}`)}">⬇ Excel</button>
        ${g.link ? `<a class="btn btn--small" href="${esc(g.link)}" target="_blank" rel="noopener" aria-label="${esc(`${tr('Гугл-таблица')}: ${p.name}`)}">📊 ${esc(tr('Гугл-таблица'))}</a>`
    : `<button type="button" class="btn btn--small" data-iv-link="${p.id}" aria-expanded="${open}">＋ ${esc(tr('Гугл-таблица'))}</button>`}</span>
        ${g.error ? `<span class="jr-small iv-warn">${esc(tr(SHEET_WHY[g.error] || SHEET_WHY.failed))}</span>` : g.frozen ? `<span class="jr-small muted">${esc(tr('в таблице – закрытые сверки'))}</span>` : ''}
        ${open ? `<form class="iv-own" data-iv-sheet-link="${p.id}">${linkFields(esc(tr('Ссылка на пустую таблицу')))}${d.sheet?.robot ? `<span class="muted jr-small">${esc(tr('Сначала откройте таблицу для {robot} с правом «Редактор».', { robot: d.sheet.robot }))}</span>` : ''}</form>` : ''}</li>`;
    }
    /** «Скачать»: за какой период, отдельный файл для каждого инвестора, общий Excel и гугл-таблица */
    function filesRow(d) {
      const g = d.sheet || {};
      const when = g.at ? tr('обновлена {date}', { date: new Date(g.at).toLocaleString(window.STAFF_LANG === 'ru' ? 'ru-RU' : 'en-GB', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' }) }) : '';
      const note = st.sheetNote || (g.error ? { text: tr(SHEET_WHY[g.error] || SHEET_WHY.failed) } : null);
      const shown = d.period.month ? monthOf(d.period.month) : `${dmy(d.period.from)} – ${dmy(d.period.to)}`;
      const chip = (id, label) => `<button type="button" class="chip" data-iv-file="${id}" aria-pressed="${st.file === id}">${esc(label)}</button>`;
      const people = d.investors.filter((p) => !p.upcoming);
      return `<section class="card iv-card iv-get" aria-labelledby="iv-get-h"><h3 id="iv-get-h">⬇ ${esc(tr('Скачать отчёты'))}</h3>
        ${period.mode() === 'all' ? '' : `<div class="chips" role="group" aria-label="${esc(tr('За какой период'))}">${chip('all', tr('За всё время'))}${chip('shown', shown)}</div>`}
        ${people.length ? `<p class="jr-small"><b>${esc(tr('Каждому инвестору'))}</b> <span class="muted">${esc(tr('Начинается с последней сверки. Только его машины, без наших расходов и допов. Можно переслать.'))}</span></p>
        <ul class="iv-people">${people.map((p) => personFiles(d, p)).join('')}</ul>` : ''}
        <p class="jr-small"><b>${esc(tr('Для нас'))}</b> <span class="muted">${esc(tr('Все инвесторы вместе, со сверкой. Инвесторам не пересылать.'))}</span></p>
        <div class="iv-actions iv-files">
        <button type="button" class="btn btn--small" data-iv-excel="all">⬇ ${esc(tr('Excel: все инвесторы'))}</button>
        ${g.link ? `<a class="btn btn--small" href="${esc(g.link)}" target="_blank" rel="noopener">📊 ${esc(tr('Гугл-таблица'))}</a>
        <button type="button" class="btn btn--small" data-iv-sheet${st.sheetBusy ? ' disabled' : ''}>⟳ ${esc(st.sheetBusy ? tr('Обновляем…') : tr('Обновить таблицы'))}</button>${when ? `<span class="muted jr-small">${esc(when)}</span>` : ''}` : ''}</div>
        ${g.link ? '' : `<form class="iv-own" data-iv-sheet-link>${linkFields(`📊 ${esc(tr('Гугл-таблица'))}`)}${g.robot ? `<span class="muted jr-small">${esc(tr('Сначала откройте таблицу для {robot} с правом «Редактор».', { robot: g.robot }))}</span>` : ''}</form>`}
        ${note ? `<p class="jr-small${note.ok ? ' muted' : ' iv-warn'}" role="status">${esc(note.text)}</p>` : ''}</section>`;
    }

    async function load() {
      if (!ctx.isBoss?.()) return;
      const seq = ++st.seq;
      st.loading = true;
      ctx.rerender();
      try {
        const data = await api(`/finance/investors?${new URLSearchParams({ lang: window.STAFF_LANG || 'ru', ...period.params() })}`);
        if (seq !== st.seq) return;
        st.data = data;
        st.failed = false;
      } catch {
        if (seq !== st.seq) return;
        st.failed = !st.data;
      }
      st.loading = false;
      ctx.rerender();
    }

    function monthLine(m) {
      const month = cap(monthOf(m.month, m.month.slice(0, 4) !== st.data.current.slice(0, 4)));
      if (m.status === 'open') return line(esc, tr('{month}: ожидается', { month }), money(m.amount), { cls: tone(m.amount), sub: m.sale ? tr('вместе с выкупом машины {sum}', { sum: money(m.sale) }) : '' });
      if (m.status === 'compare') return line(esc, tr('{month}: для сравнения', { month }), money(m.amount), { cls: 'muted' });
      if (m.status === 'debt') return line(esc, tr('{month}: задолженность', { month }), money(m.left), { cls: 'debt', sub: [m.sale ? tr('вместе с выкупом машины {sum}', { sum: money(m.sale) }) : '', m.left !== m.amount ? tr('по расчёту {sum}', { sum: money(m.amount) }) : ''].filter(Boolean).join(' · ') });
      if (m.status === 'minus') return line(esc, tr('{month}: минус перешёл дальше', { month }), money(m.amount), { cls: 'bad' });
      const { paid, offset } = closedBy(m);
      const label = m.amount <= 0 ? '{month}: платить нечего' : paid < 1 && offset >= 1 ? '{month}: зачтено в счёт долга' : '{month}: выплачено';
      return line(esc, tr(label, { month }), money(m.amount), { cls: 'muted', sub: [m.sale ? tr('вместе с выкупом машины {sum}', { sum: money(m.sale) }) : '', paid >= 1 && offset >= 1 ? closedText(m) : ''].filter(Boolean).join(' · ') });
    }

    /** «Выплачено»: нажали — каждая выплата: когда, сколько, как и откуда запись */
    function paidBlock(p, label, sum) {
      if (!p.payouts.length) return '';
      const open = st.paid.has(p.id);
      const days = p.payouts.map((x) => x.date).sort();
      const when = days.length > 1 ? tr('выплат: {n}, с {from} по {to}', { n: days.length, from: dmy(days[0]), to: dmy(days[days.length - 1]) }) : dmy(days[0]);
      return `<button type="button" class="iv-line iv-paid" data-iv-paid="${p.id}" aria-expanded="${open}"><span>${esc(label)}<small>${esc(when)}</small></span><b>${esc(money(sum))} <i aria-hidden="true">${open ? '▴' : '▾'}</i></b></button>
        ${open ? payoutList(esc, p.payouts, true) : ''}`;
    }

    /** «Всё время»: из начисленного — старый долг и уже выплаченное, и сколько осталось */
    function leftBlock(p) {
      if (period.mode() !== 'all' || p.upcoming || st.data.period.from > p.start || (!p.checked && !p.opening && !p.paid)) return '';
      const left = p.totals.amount + p.opening - p.paid;
      return `<div class="iv-left">${p.opening ? line(esc, tr(p.opening < 0 ? 'Долг инвестора компании до {date}' : 'Долг компании инвестору до {date}', { date: fullDayName(p.start) }), money(p.opening)) : p.checked ? zeroLine(esc, p.start) : ''}${p.paid ? paidBlock(p, tr('Выплачено'), -p.paid) : ''}${line(esc, tr(left < 0 ? 'Инвестор должен компании' : 'Осталось'), money(Math.abs(left)), { cls: left < 0 ? 'bad' : 'good' })}</div>`;
    }

    function card(p) {
      const t = p.totals;
      const open = st.open.has(p.id);
      const d = st.data;
      const period1 = d.period.month ? monthOf(d.period.month, d.period.month.slice(0, 4) !== d.current.slice(0, 4)) : '';
      const past = p.months.filter((m) => m.month !== d.period.month);
      const why = costsText(p.rows);
      const left = leftBlock(p);
      // Наш долг за время до начала расчёта: пока не отдали — на виду, как долг за месяц
      const before = p.openingLeft > 0 && !left ? line(esc, tr('Долг компании инвестору до {date}', { date: fullDayName(p.start) }), money(p.openingLeft), { cls: 'debt', sub: p.openingLeft < p.opening ? tr('было {sum}', { sum: money(p.opening) }) : '' }) : '';
      const opening = open && !before ? openingLine(esc, p.opening, p.start, p.checked) : '';
      return `<article class="card iv-card${open ? ' iv-card--open' : ''}" data-iv-card="${p.id}">
        <header class="iv-top"><h3>${esc(p.name)} · ${p.percent} %${startText(p) ? ` <small class="muted">${esc(startText(p))}</small>` : ''}</h3>${p.upcoming ? '' : `<b class="iv-sum iv-sum--${tone(t.amount)}">${esc(money(t.amount))}</b>`}</header>
        ${p.upcoming ? `<p class="cab-tip">${esc(tr('До {date} машины работают на нас: доли и долга нет, цифры ниже — только для сравнения.', { date: fullDayName(p.start) }))}</p>` : ''}
        ${open ? '' : `<p class="muted jr-small">${esc(p.rows.map((r) => `${r.model} #${r.plate}`).join(', '))}</p>`}
        <p class="jr-small">${esc([period1 ? tr('Аренда за {month} {sum}', { month: period1, sum: money(t.rent) }) : tr('Аренда {sum}', { sum: money(t.rent) }), tr('доля {sum}', { sum: money(t.share) }), tr('расходы {sum}', { sum: minus(t.costs) }), t.sale ? tr('выкуп машины {sum}', { sum: money(t.sale) }) : ''].filter(Boolean).join(' · '))}${why && !open ? `<small class="muted">${esc(why)}</small>` : ''}</p>
        ${left}
        ${p.debtFrom ? `<p class="cab-tip">${esc(tr('Долг за время до {date} в балансе компании не учтён.', { date: fullDayName(p.debtFrom) }))}</p>` : ''}
        ${p.upcoming || d.period.from >= p.start ? '' : p.checked ? closedTip(esc, p.start) : d.period.to < p.start ? `<p class="cab-tip">${esc(tr('Этот период — только для сравнения, в задолженность не входит.'))}</p>` : mixedTip(esc, p.start)}
        <div class="iv-actions"><button type="button" class="btn btn--small iv-eye" data-iv-eye="${p.id}">👁 ${esc(tr('Глазами инвестора'))}</button>
          <button type="button" class="btn btn--small" data-iv-open="${p.id}" aria-expanded="${open}">${esc(open ? tr('Свернуть') : tr('Подробнее'))}</button>
          <button type="button" class="btn btn--small" data-iv-excel="${p.id}">⬇ ${esc(tr('Excel для инвестора'))}</button>
          ${st.data.sheets?.[p.id]?.link ? `<a class="btn btn--small" href="${esc(st.data.sheets[p.id].link)}" target="_blank" rel="noopener">📊 ${esc(tr('Гугл-таблица'))}</a>` : ''}
          <button type="button" class="btn btn--small" data-iv-pay-open="${p.id}" data-amount="${p.debt}">${esc(tr('Записать выплату'))}</button>
          ${p.upcoming ? '' : `<button type="button" class="btn btn--small" data-iv-close-open="${p.id}" data-start="${esc(p.start)}" aria-expanded="${close.isOpen(p.id)}">🔒 ${esc(tr('Закрыть сверку'))}</button>`}</div>
        ${pay.form(p.id)}${close.form(p)}
        ${closedList(esc, p.closings, true)}
        ${open ? `<div class="iv-bar-row">${viewChips(esc)}${legendOf(esc, p.rows)}</div>
        <div class="iv-cars">${p.rows.map((r) => carCard(esc, r, { own: false, rows: p.rows, period: d.period, totalLabel: period1 ? tr('Итого за {month}', { month: period1 }) : tr('Итого за период') })).join('')}</div>` : ''}
        <div class="iv-months">${(open ? past : past.slice(0, 3)).map(monthLine).join('')}${before}
        ${p.minus > 0 ? line(esc, tr('Минус переходит дальше'), money(-p.advance), { cls: 'bad' }) : p.advance > 0 ? line(esc, tr('Выплачено вперёд'), money(p.advance), { cls: 'good' }) : ''}</div>
        ${left ? '' : p.payouts.length ? `${opening}${paidBlock(p, `💸 ${tr('Выплачено за всё время')}`, p.paid)}` : open ? `<h4>💸 ${esc(tr('Выплаты'))}</h4>${opening}${payoutList(esc, [], true)}` : ''}
      </article>`;
    }

    function render() {
      if (!ctx.isBoss?.()) return '';
      keepFocus();
      pay.read();
      close.read();
      period.read();
      const d = st.data;
      const head = `<h2>📈 ${esc(tr('Инвесторы'))}</h2>`;
      if (!d) return `<section class="iv-fin" id="fin-investors">${head}<div class="empty">${esc(st.failed ? tr('Не удалось загрузить инвесторов.') : tr('Загружаем…'))}</div></section>`;
      if (!d.investors.length) return `<section class="iv-fin" id="fin-investors">${head}<p class="muted jr-small">${esc(tr('Инвесторов с машинами нет. Доля — в «Доступах», инвестор машины — в её карточке.'))}</p></section>`;
      // С какого месяца копится долг в балансе: у кого он пока только в отчёте — не считаем
      const since = (d.investors.filter((p) => !p.debtFrom && p.debt > 0).map((p) => p.since).sort()[0]) || d.current;
      return `<section class="iv-fin${st.loading ? ' fin--loading' : ''}" id="fin-investors">${head}
        ${period.html(esc, d.period, d.first)}
        ${filesRow(d)}
        <div class="iv-tiles iv-tiles--${d.totals.owes > 0 ? 3 : 2}">
          ${tile(esc, tr('Ожидается за {month}', { month: monthOf(d.current, false) }), money(d.totals.openAmount), d.totals.openAmount < 0 ? 'main-bad' : 'main')}
          ${tile(esc, tr('Задолженность с {month}', { month: monthFrom(since) }), money(d.totals.debt), d.totals.debt > 0 ? 'debt' : '', d.totals.pastDebt > 0 ? tr('и {sum} за прошлое, в баланс не входит', { sum: money(d.totals.pastDebt) }) : '')}
          ${d.totals.owes > 0 ? tile(esc, tr('Инвесторы должны нам'), money(d.totals.owes), 'debt') : ''}
        </div>
        <div class="iv-list">${d.investors.map(card).join('')}</div>
        <p class="muted jr-small">${esc(tr('Доля считается только от аренды. Ремонт, запчасти, химчистка, страховка, техосмотр, годовой налог, кредит за машину и банковские расходы по нему — расходы инвестора. Допы, мойка, топливо и такси — наши, в расчёт не входят.'))}</p>
      </section>`;
    }

    function onClick(event) {
      const el = event.target;
      if (!el.closest('#fin-investors')) return false;
      const open = el.closest('[data-iv-open]');
      if (open) {
        const id = Number(open.dataset.ivOpen);
        if (st.open.has(id)) st.open.delete(id); else st.open.add(id);
        ctx.rerender();
        return true;
      }
      const paid = el.closest('[data-iv-paid]');
      if (paid) {
        const id = Number(paid.dataset.ivPaid);
        if (st.paid.has(id)) st.paid.delete(id); else st.paid.add(id);
        ctx.rerender();
        return true;
      }
      const range = el.closest('[data-iv-file]');
      if (range) { st.file = range.dataset.ivFile; ctx.rerender(); return true; }
      const file = el.closest('[data-iv-excel]');
      if (file) { excel(file.dataset.ivExcel); return true; }
      if (el.closest('[data-iv-sheet]')) { refreshSheet(); return true; }
      const add = el.closest('[data-iv-link]');
      if (add) {
        const id = Number(add.dataset.ivLink);
        st.link = st.link === id ? null : id;
        ctx.rerender();
        if (st.link) setTimeout(() => document.querySelector(`[data-iv-sheet-link="${id}"] input`)?.focus(), 0);
        return true;
      }
      const eye = el.closest('[data-iv-eye]');
      if (eye) { ctx.openInvestor?.(Number(eye.dataset.ivEye)); return true; }
      const deal = el.closest('[data-iv-deal]');
      if (deal) { ctx.openDeal?.(Number(deal.dataset.ivDeal)); return true; }
      if (viewClick(el)) { ctx.rerender(); return true; }
      return period.onClick(el) || close.onClick(el) || pay.onClick(el);
    }
    function onSubmit(event) {
      const hit = event.target.closest?.('#fin-investors [data-ivp-own], #fin-investors [data-iv-close], #fin-investors [data-iv-pay], #fin-investors [data-iv-sheet-link]');
      if (!hit) return false;
      event.preventDefault();
      if (hit.matches('[data-iv-sheet-link]')) { refreshSheet(hit.elements.link.value.trim(), Number(hit.dataset.ivSheetLink) || null); return true; }
      return period.onSubmit(hit) || close.onSubmit(hit) || pay.onSubmit(hit);
    }
    /** Из «Парка»: раскрыть карточку этого инвестора и показать её, когда «Финансы» загрузятся */
    function show(id) {
      st.open = new Set([Number(id)]);
      const until = Date.now() + 15000;
      const seek = () => {
        const el = document.querySelector(`#fin-investors [data-iv-card="${Number(id)}"]`);
        if (el) el.scrollIntoView({ block: 'start' });
        else if (Date.now() < until) setTimeout(seek, 200);
      };
      setTimeout(seek, 0);
    }
    return { load, render, onClick, onSubmit, show };
  }

  /* ------------------------------------------------------------ «📊 Отчёт по машине» */

  function report(ctx) {
    const { api, esc } = ctx;
    const st = { plate: null, title: '', data: null, failed: false, loading: false, seq: 0 };
    const period = makePeriod('rep', ['month', 'quarter', 'half', 'year', 'own'], () => load());

    function dialog() {
      let dlg = document.getElementById('iv-report');
      if (dlg) return dlg;
      dlg = document.createElement('dialog');
      dlg.id = 'iv-report';
      dlg.className = 'sheet iv-sheet';
      dlg.addEventListener('click', (event) => {
        if (event.target === dlg || event.target.closest('[data-iv-close]')) { dlg.close(); return; }
        const deal = event.target.closest('[data-iv-deal]');
        if (deal) { ctx.openDeal?.(Number(deal.dataset.ivDeal)); return; }
        period.onClick(event.target);
      });
      dlg.addEventListener('submit', (event) => { event.preventDefault(); period.onSubmit(event.target); });
      document.body.append(dlg);
      return dlg;
    }

    async function load() {
      const seq = ++st.seq;
      st.loading = true;
      paint();
      try {
        const data = await api(`/fleet/money?${new URLSearchParams({ plate: st.plate, lang: ctx.lang(), ...period.params() })}`);
        if (seq !== st.seq) return;
        st.data = data;
        st.failed = false;
      } catch {
        if (seq !== st.seq) return;
        st.failed = true;
      }
      st.loading = false;
      paint();
    }

    function open(plate, title) {
      Object.assign(st, { plate, title, data: null, failed: false });
      period.reset();
      const dlg = dialog();
      paint();
      if (!dlg.open) dlg.showModal();
      load();
    }

    function paint() {
      const dlg = dialog();
      period.read();
      dlg.setAttribute('aria-label', tr('Отчёт по машине'));
      const top = dlg.scrollTop;
      dlg.innerHTML = html();
      dlg.scrollTop = top;
    }

    function html() {
      const d = st.data;
      const inv = d?.investor;
      return `<div class="sheet__body iv-report${st.loading && d ? ' fin--loading' : ''}">
        <div class="sheet__head"><div><p class="muted jr-small">📊 ${esc(tr('Отчёт по машине'))}</p><h2>${esc(d?.model || st.title)} <span class="car__plate">#${esc(d?.plate || st.plate)}</span></h2>
          ${inv || d?.investorFrom ? `<p class="muted jr-small">📈 ${esc([tr('Инвестор: {name} · {n} % от аренды', { name: (inv || d.investorFrom).name, n: (inv || d.investorFrom).percent }), d.bought ? tr('выкуплена {date}', { date: fullDate(d.bought.day) }) : '', d.investorFrom ? tr('расчёт с {date}', { date: fullDayName(d.investorFrom.start) }) : ''].filter(Boolean).join(' · '))}</p>` : ''}</div>
          <button type="button" class="btn btn--small" data-iv-close aria-label="${esc(tr('Закрыть'))}">✕</button></div>
        ${period.html(esc, d?.period)}
        ${st.failed ? `<div class="empty">${esc(tr('Не удалось загрузить отчёт. Проверьте связь и попробуйте ещё раз.'))}</div>` : !d ? `<div class="empty">${esc(tr('Загружаем…'))}</div>` : body(d)}
      </div>`;
    }

    function body(d) {
      const inv = d.investor;
      const damageLeft = d.damage - (inv?.covered || 0);
      // У машины инвестора бледные значки — наши расходы (топливо, такси и прочее), у нашей — все наши, бледнить нечего
      const costs = d.costs.flatMap((c) => c.items.map((x) => ({ day: x.day, cat: c.cat, label: c.label, sum: x.thb, ours: Boolean(inv) && c.payer !== 'investor' })));
      return `<section class="card iv-card"><p class="muted jr-small">${esc(useText(d, d.period.open))}</p>
          ${calendar(esc, { spans: d.spans, marks: costs.map((x) => markOf(x, x.ours)), from: d.period.from, to: d.period.to, noData: d.noData })}
          ${legend(esc, costs.map((x) => ({ icon: iconOf({ type: 'cost', cat: x.cat }), ours: x.ours, name: nameOf({ type: 'cost', cat: x.cat, label: x.label }).toLowerCase() })))}</section>
        <div class="iv-tiles iv-tiles--3">
          ${tile(esc, tr('Аренда'), money(d.rent))}
          ${tile(esc, tr('Допы'), money(d.extras), '', d.logistic ? tr('после топлива и такси: {sum}', { sum: money(d.extrasNet) }) : '')}
          ${tile(esc, tr('Загрузка'), daysOf(d.rentedDays, d.days), '', `${d.utilization} %`)}
          ${tile(esc, tr('Все расходы'), money(d.costsTotal))}
          ${inv ? tile(esc, tr('Инвестору'), money(inv.net), inv.net < 0 ? 'bad' : '') : ''}
          ${tile(esc, tr('Наша прибыль'), money(d.profit), d.profit < 0 ? 'main-bad' : 'main')}
        </div>
        <section class="card iv-card"><h4>${esc(tr('Как посчитано'))}</h4>
          ${inv ? line(esc, tr('Наша доля от аренды {sum}', { sum: money(d.rent) }), money(d.rent - inv.share)) : line(esc, tr('Аренда'), money(d.rent))}
          ${line(esc, tr('Допы'), money(d.extras), { sub: d.extraParts.map((x) => `${x.label} ${money(x.thb)}`).join(', ') })}
          ${line(esc, tr('Топливо и такси'), minus(d.logistic), { cls: d.logistic ? 'bad' : 'muted' })}
          ${damageLeft ? line(esc, tr('Удержано с клиентов за повреждения'), money(damageLeft)) : ''}
          ${d.ours ? line(esc, tr('Наши расходы по машине'), minus(d.ours), { cls: 'bad' }) : ''}
          ${inv && d.profit !== d.rent - inv.share + d.extrasNet + damageLeft - d.ours ? line(esc, tr('Минус инвестора, который мы обнулили'), money(d.profit - (d.rent - inv.share + d.extrasNet + damageLeft - d.ours)), { cls: 'bad' }) : ''}
          ${line(esc, tr('Наша прибыль'), money(d.profit), { cls: `total iv-line--${tone(d.profit)}` })}
        </section>
        ${inv ? `<section class="card iv-card"><h4>📈 ${esc(tr('Инвестору'))}</h4>
          ${line(esc, tr('Доля от аренды'), money(inv.share))}
          ${line(esc, tr('Расходы инвестора'), minus(inv.costs), { cls: inv.costs ? 'bad' : 'muted', sub: inv.covered ? tr('ещё {sum} оплатил клиент', { sum: money(inv.covered) }) : '' })}
          ${line(esc, tr('Итого'), money(inv.net), { cls: `total iv-line--${tone(inv.net)}` })}</section>` : ''}
        <section class="card iv-card"><h4>${esc(tr('Аренды и доходы'))}</h4>${d.income.map(incomeLine).join('') || `<p class="muted jr-small">${esc(tr('За этот период доходов нет.'))}</p>`}</section>
        <section class="card iv-card"><h4>${esc(tr('Расходы'))}</h4>${d.costs.map((c) => costLines(c, inv)).join('') || `<p class="muted jr-small">${esc(tr('За этот период расходов нет.'))}</p>`}
          ${d.costs.length ? line(esc, tr('Все расходы'), money(d.costsTotal), { cls: 'total' }) : ''}</section>
        ${d.capital.length ? `<section class="card iv-card"><h4>${esc(tr('Не входит в прибыль'))}</h4>${d.capital.map((c) => costLines(c, null)).join('')}</section>` : ''}
        <p class="muted jr-small">${esc(tr('Деньги — в день, когда их получили или заплатили.'))}${d.firstDay ? ` ${esc(tr('Записи по машине есть с {date}.', { date: `${dm(d.firstDay)}.${d.firstDay.slice(0, 4)}` }))}` : ''}</p>`;
    }

    function incomeLine(g) {
      const parts = new Map();
      for (const x of g.items) {
        const name = x.type === 'rent' ? (x.label === 'refund' || (x.thb < 0 && x.label !== 'swap') ? tr('возврат за аренду') : x.label === 'prepaid' ? tr('предоплата') : x.label === 'swap' ? tr('пересадка') : tr('аренда')) : String(x.label).toLowerCase();
        parts.set(name, (parts.get(name) || 0) + x.thb);
      }
      const when = g.rental ? dates(g.from, g.to) : dm(g.from);
      return line(esc, when, money(g.total), { cls: g.total < 0 ? 'bad' : '', sub: [...parts].map(([n, s]) => `${n} ${money(s)}`).join(', ') });
    }

    function costLines(c, inv) {
      const who = c.payer === 'logistic' ? tr('из допов') : inv && c.payer === 'investor' ? tr('платит инвестор') : inv && c.payer === 'us' ? tr('платим мы') : '';
      const items = c.items.slice().sort((a, b) => b.day.localeCompare(a.day));
      return `<details class="iv-cat"${items.length <= 4 ? ' open' : ''}><summary><span>${esc(tr(c.label))}${who ? ` <small>${esc(who)}</small>` : ''}</span><b>${esc(money(c.thb))}</b></summary>
        <ul>${items.map((x) => `<li><span>${esc(x.monthly ? dayOf(x) : `${dm(x.day)}.${x.day.slice(0, 4)}`)}${x.text ? ` · ${esc(x.text)}` : ''}${x.covered ? ` · ${esc(tr('{sum} оплатил клиент', { sum: money(x.covered) }))}` : ''}</span><b>${esc(money(x.thb))}</b></li>`).join('')}</ul></details>`;
    }

    return { open };
  }

  /* ------------------------------------------------------------ Фильтр по инвесторам в «Парке» и «Календаре» */

  /**
   * Чьи машины показывать (решение владельца 26.12): все, наши или одного инвестора — только владельцу и админу.
   * Кнопки — у кого есть машины; новый инвестор появляется сам. Выбран инвестор — строка с его месяцем и кнопками
   * ctx: { api, esc, isBoss, fleet, cars, chosen, openInvestor, openCalc, rerender }
   */
  function park(ctx) {
    const { api, esc } = ctx;
    const FRESH_MS = 60000;
    const briefs = new Map();
    let owners = { of: null, map: null };

    /** Карточка техники → инвестор; только те, у кого он есть */
    function ownerOf(car) {
      const f = ctx.fleet();
      if (owners.of !== f) {
        const people = new Map((f?.investors || []).map((p) => [p.id, p]));
        owners = { of: f, map: new Map((f?.vehicles || []).filter((v) => people.has(v.investorId)).map((v) => [v.id, people.get(v.investorId)])) };
      }
      return owners.map.get(car.vehicleId) || null;
    }
    const chosen = () => String(ctx.chosen() || 'all');

    /** Подходит ли машина под выбранную кнопку */
    function match(car) {
      const c = chosen();
      if (c === 'all' || !ctx.isBoss()) return true;
      const p = ownerOf(car);
      return c === 'ours' ? !p : String(p?.id) === c;
    }

    async function load(id) {
      const b = briefs.get(id) || briefs.set(id, {}).get(id);
      if (b.busy || Date.now() - (b.at || 0) < FRESH_MS) return;
      b.busy = true;
      try { b.data = await api(`/investor/brief?id=${id}`); } catch { /* строка останется без денег — кнопки работают */ }
      b.busy = false;
      b.at = Date.now();
      if (chosen() === String(id)) ctx.rerender();
    }

    function line(p, cars) {
      load(p.id);
      const d = briefs.get(p.id)?.data;
      const rented = cars.filter((c) => c.status === 'rent').length;
      const month = d ? monthOf(d.month, false) : '';
      const facts = [tr('в аренде {n} из {total}', { n: rented, total: cars.length })];
      if (d?.upcoming) facts.push(tr('аренда за {month} {sum}, пока вся наша', { month, sum: money(d.rent) }));
      else if (d) {
        facts.push(tr('аренда за {month} {sum}', { month, sum: money(d.rent) }), tr('инвестору ожидается {sum}', { sum: money(d.expected) }));
        facts.push(d.debt > 0 ? tr('долг {sum}', { sum: money(d.debt) }) : tr('долга нет'));
      }
      return `<div class="iv-park" role="status"><p><b>📈 ${esc(p.name)}</b> · ${esc([tr('{n} % от аренды', { n: d?.percent ?? p.percent }), d ? startText(d) : ''].filter(Boolean).join(' · '))}<br><span class="muted">${esc(facts.join(' · '))}</span></p>
        <div class="iv-park__go"><button type="button" class="btn btn--small" data-ivk-eye="${p.id}">👁 ${esc(tr('Глазами инвестора'))}</button>
          <button type="button" class="btn btn--small" data-ivk-calc="${p.id}">📊 ${esc(tr('Расчёты'))}</button></div></div>`;
    }

    function html() {
      if (!ctx.isBoss()) return '';
      const groups = new Map();
      let ours = 0;
      for (const car of ctx.cars()) {
        const p = ownerOf(car);
        if (!p) ours++;
        else (groups.get(p.id) || groups.set(p.id, { p, cars: [] }).get(p.id)).cars.push(car);
      }
      if (!groups.size) return '';
      const c = chosen();
      const chip = (id, label) => `<button type="button" class="chip" data-filter="investor" data-value="${id}" aria-pressed="${c === String(id)}">${esc(label)}</button>`;
      const list = [...groups.values()].sort((a, b) => a.p.id - b.p.id);
      const one = list.find((g) => String(g.p.id) === c);
      return `<div class="chips iv-owners" role="group" aria-label="${esc(tr('Чьи машины'))}">${chip('all', tr('Вся техника'))}${chip('ours', `${tr('Наши')} ${ours}`)}${list.map((g) => chip(g.p.id, `📈 ${g.p.name} ${g.cars.length}`)).join('')}</div>
        ${one ? line(one.p, one.cars) : ''}`;
    }

    function onClick(el) {
      const eye = el.closest('[data-ivk-eye]');
      if (eye) { ctx.openInvestor(Number(eye.dataset.ivkEye)); return true; }
      const calc = el.closest('[data-ivk-calc]');
      if (calc) { ctx.openCalc(Number(calc.dataset.ivkCalc)); return true; }
      return false;
    }
    return { html, match, onClick };
  }

  window.STAFF_INVESTOR = { create, finance, report, park };
})();
