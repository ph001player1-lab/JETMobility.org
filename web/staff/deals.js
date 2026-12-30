/*
 * Карточки брони, аренды и сервиса (Б-0431, А-0412, С-0077).
 *   — Раздел «Брони · аренды · сервис» в карточке техники. На компьютере — лента дат по
 *     месяцам: прошлые карточки уходят влево «паровозиком», текущая выделена цветом,
 *     будущие — справа. На телефоне (и кнопкой «Список») — «Сейчас / Впереди / Было».
 *   — Окно карточки: шаги, клиент, даты, техника (замены), ошибки этой карточки, деньги
 *     (тем, кому открыты оплаты), договор и документы, история, «Изменить даты и клиента»,
 *     выбор при замене техники (та же аренда или новая).
 *   — Карточки клиента (CRM), поиск по номеру в «Парке», переход из календаря.
 * Тексты — trRu (lang.js, словари tr.<язык>.js).
 */
(function () {
  'use strict';

  const ICON = { rent: '🔑', booking: '📅', service: '🔧', service_plan: '🛠' };
  const PFX = { ru: { rent: 'А', booking: 'Б', service: 'С' }, other: { rent: 'R', booking: 'B', service: 'S' } };
  const VIEW_KEY = 'jm_deals_view';
  const DAY = 86400000;
  const PX_DAY = 14;
  const MIN_W = 150;
  const LANE_H = 68;
  const HEAD_H = 46;
  const PAST_SHOWN = 5;
  const STALE_MS = 15000;
  // Те же деньги записаны ещё раз — кем и что посчитано
  const TWIN_NOTE = { returned: 'возврат записала бухгалтер, посчитано один раз', issue: 'деньги внесла бухгалтер, посчитано один раз' };

  function create(ctx) {
    const { api, esc } = ctx;
    const tr = (s, p) => window.trRu(s, p);
    const pfx = (window.STAFF_LANG || 'en') === 'ru' ? PFX.ru : PFX.other;
    const locale = window.STAFF_LOCALE || 'en-GB';
    const savedView = () => { try { return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'line'; } catch { return 'line'; } };
    const st = { byVeh: new Map(), loading: new Set(), failed: new Set(), view: savedView(), more: new Set(), scroll: new Map(),
      stack: [], card: null, canEdit: false, canFix: false, canMoney: false, edit: false, msg: null, saving: false, hits: null, hitsFor: '' };

    /* ------------------------------------------------------------ Общее */

    const noOf = (c) => (c && c.num ? `${pfx[c.kind]}-${String(c.num).padStart(4, '0')}` : '—');
    const KIND = { rent: () => tr('Аренда'), booking: () => tr('Бронь'), service: () => tr('Сервис') };
    const titleOf = (c) => `${KIND[c.kind]()} ${noOf(c)}`;
    // Даты — по Пхукету (как во всём портале), а не по часам телефона или компьютера
    const timeZone = 'Asia/Bangkok';
    const BKK = 7 * 3600000;
    const yearOf = (t) => new Date(t + BKK).getUTCFullYear();
    const thisYear = yearOf(Date.now());
    const fmtD = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone });
    const fmtDY = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone });
    const fmtMonth = new Intl.DateTimeFormat(locale, { month: 'long', timeZone });
    const fmtMonthY = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone });
    // Начало месяца в Пхукете: monthStart(t, +1) — следующего
    const monthStart = (t, add = 0) => { const x = new Date(t + BKK); return Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + add, 1) - BKK; };
    // «2026-12-07» — день в Бангкоке; ISO со временем — момент
    const dateOf = (v) => (v ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T12:00:00+07:00` : v) : null);
    const d = (v) => { const x = dateOf(v); return x ? (yearOf(x.getTime()) === thisYear ? fmtD : fmtDY).format(x) : '?'; };
    // Части аренды: «04.01–10.01»; конец части — полночь после последнего дня, показываем сам день
    const fmtDm = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', timeZone });
    const lastDay = (v) => new Date(dateOf(v).getTime() - 1);
    const money = (n) => ctx.money(Math.round(n || 0));
    const isWide = () => window.matchMedia('(min-width: 900px)').matches;

    const STATE = {
      rent: { active: 'идёт', overdue: 'срок прошёл', closed: 'закрыта', swapped: 'замена — новая аренда' },
      booking: { planned: 'впереди', waiting: 'ждёт выдачи', issued: 'выдана', cancelled: 'отменена', missed: 'не выдана' },
      service: { active: 'в ремонте', done: 'готово' }
    };
    const stateText = (c) => tr(STATE[c.kind]?.[c.state] || c.state);

    /** Где карточка: сейчас, впереди или в прошлом */
    function phaseOf(c) {
      if (c.kind === 'rent') return c.state === 'active' || c.state === 'overdue' ? 'now' : 'past';
      if (c.kind === 'booking') return c.state === 'waiting' ? 'now' : c.state === 'planned' ? 'future' : 'past';
      return c.state === 'active' ? 'now' : 'past';
    }
    const worst = (c) => ((c.problems || []).some((p) => p.level === 'bad') ? 'bad' : (c.problems || []).some((p) => p.level === 'warn') ? 'warn' : '');

    /** Даты карточки одной строкой */
    function datesText(c) {
      if (c.kind === 'booking') return c.noDates ? tr('даты не указаны') : `${d(c.from)} → ${d(c.to)}`;
      if (c.kind === 'service') return `${c.start ? d(c.start) : '?'} → ${c.end ? d(c.end) : c.until ? `${d(c.until)} (${tr('план')})` : tr('сейчас')}`;
      // Возврат по плану — с часом (расчётный час или время из договора)
      const planHm = c.planEnd ? ` ${new Date(Date.parse(c.planEnd) + 7 * 3600000).toISOString().slice(11, 16)}` : '';
      const end = c.end ? d(c.end) : c.until ? `${d(c.until)}${planHm}${c.state === 'overdue' ? '' : ` (${tr('план')})`}` : '…';
      return `${d(c.start)} → ${end}`;
    }
    function daysOf(c) {
      if (c.kind !== 'rent') return 0;
      const a = Date.parse(c.start);
      const b = c.end ? Date.parse(c.end) : c.until ? Date.parse(`${c.until}T12:00:00+07:00`) : Date.now();
      return Math.max(1, Math.round((b - a) / DAY));
    }

    /** Ошибка карточки текстом; ссылка на другую карточку — кнопкой */
    function problemHtml(p) {
      const link = p.with ? `<button type="button" class="link" data-dl-open="${p.with.id}">${esc(titleOf(p.with))}</button>` : '';
      const text = {
        overlap: () => `${esc(tr('Даты пересекаются:'))} ${link}`,
        overdue: () => esc(tr('Срок аренды прошёл {n} дн. — возврата нет', { n: p.days })),
        not_issued: () => esc(tr('Бронь не выдана: выдача была {date}', { date: d(p.since) })),
        missed: () => esc(tr('Бронь не выдана — отмените её или отметьте выдачу')),
        no_client: () => esc(tr('Нет клиента')),
        no_dates: () => esc(tr('В отчёте нет дат брони: машину она не занимает, даты спросит Аналитик')),
        no_return: () => esc(tr('Возврат не отмечен: аренду закрыла следующая выдача')),
        no_act: () => esc(tr('Нет акта возврата по договору')),
        debt: () => esc(tr('Долг по договору: {sum}', { sum: money(p.sum) })),
        ws_override: () => esc(tr('Проверка «Верно: Автопрокат»: эта запись портала не учитывается')),
        // В Автопрокате продлили: проверено — срок до даты Автопроката; нет — «внесите продление»
        repair_overlap: () => esc(tr('Пересекается с ремонтом до {date} — перенесите бронь на другую машину или сократите ремонт', { date: d(p.until) })),
        // Даты брони в Автопрокате другие: не проверено — выбрать, что верно; «Верно: портал» — исправить в Автопрокате
        ws_dates: () => {
          const ws = p.wsTo ? `${d(p.wsFrom)}–${d(p.wsTo)}` : tr('с {from} (идёт дальше {date})', { from: d(p.wsFrom), date: d(p.seen) });
          return esc(p.checked
            ? tr('Проверено ({who}): верно в портале. В Автопрокате {ws} — исправьте там', { who: p.checked.by || '', ws })
            : tr('Даты брони разные: в портале {portal}, в Автопрокате {ws}. Это один клиент или два?', { portal: `${d(p.from)}–${d(p.to)}`, ws }));
        },
        ws_extended: () => esc(p.checked
          ? tr('Срок продлён по Автопрокату до {date} (проверено). В портале — до {portal}: продление не внесено', { date: d(p.until), portal: d(p.portalUntil) })
          : tr('В Автопрокате продлено до {date} — внесите продление', { date: d(p.until) }))
      }[p.code];
      const icon = p.level === 'bad' ? '⛔' : p.level === 'warn' ? '⚠️' : 'ℹ️';
      return `<div class="dl-prob dl-prob--${p.level}">${icon} ${text ? text() : esc(p.code)}</div>`;
    }

    /* ------------------------------------------- Раздел в карточке техники */

    /** Раздел в раскрытой карточке техники (данные — из памяти, обновление — после отрисовки) */
    function section(car) {
      if (!car?.vehicleId) return '';
      const data = st.byVeh.get(car.vehicleId);
      return `<div class="dl-sec" data-dl-veh="${car.vehicleId}">${data ? sectionInner(data.data) : sectionLoading(car.vehicleId)}</div>`;
    }
    const sectionLoading = (id) => `<div class="dl-sec__head"><b>${esc(tr('Брони · аренды · сервис'))}</b></div>
      <div class="muted">${esc(st.failed.has(id) ? tr('Не удалось загрузить карточки') : tr('Загружаю…'))}</div>`;

    function sectionInner(data) {
      const wide = isWide();
      const view = wide ? st.view : 'list';
      const errs = data.cards.filter((c) => phaseOf(c) !== 'past' || recent(c, data)).reduce((n, c) => n + (c.problems || []).filter((p) => p.level !== 'info').length, 0);
      const toggle = wide ? `<span class="dl-views">
          <button type="button" class="chip" data-dl-view="line" aria-pressed="${view === 'line'}">📆 ${esc(tr('Лента'))}</button>
          <button type="button" class="chip" data-dl-view="list" aria-pressed="${view === 'list'}">☰ ${esc(tr('Список'))}</button></span>` : '';
      // Пусто — всё равно лента (пустая сетка дней): видно, что записей нет, и есть куда внести прошлую аренду
      const any = data.cards.length || data.plan || data.wsOnly.length;
      return `<div class="dl-sec__head"><b>${esc(tr('Брони · аренды · сервис'))}</b>${errs ? ` <span class="pill dl-errpill">⚠️ ${esc(tr('ошибок: {n}', { n: errs }))}</span>` : ''}${toggle}</div>
        ${statsHtml(data)}
        ${any && view === 'list' ? listHtml(data) : timeline(data)}
        ${any ? '' : `<div class="muted jr-small">${esc(tr('Пока нет ни броней, ни аренд, ни ремонтов.'))}</div>`}
        ${deletedHtml(data)}`;
    }
    /** «Аренд всего: N, из них бесплатных: M» и «＋ Прошлая аренда» (владелец, админ, менеджер) */
    function statsHtml(data) {
      const s = data.stats || { rents: 0, free: 0 };
      const text = s.free ? tr('Аренд всего: {n}, из них бесплатных: {m}', { n: s.rents, m: s.free }) : tr('Аренд всего: {n}', { n: s.rents });
      const add = data.canFix ? ` · <button type="button" class="link jr-small" data-dl-pastopen="${data.vehicleId}">＋ ${esc(tr('Прошлая аренда'))}</button>` : '';
      return `<div class="dl-stats jr-small"><span>${esc(text)}</span>${add}</div>`;
    }
    /** Удалённые админом записи: что, когда, кто и почему */
    const DEL_KIND = { rent: 'Аренда', booking: 'Бронь', service: 'Ремонт' };
    function deletedHtml(data) {
      const list = data.deleted || [];
      if (!list.length) return '';
      return `<details class="dl-hist dl-deleted"><summary>🗑 ${esc(tr('Удалённые: {n}', { n: list.length }))}</summary><ol>${list.map((x) => `<li>
        <b>${esc(tr(DEL_KIND[x.kind] || x.kind))}${x.no ? ` ${esc(x.no)}` : ''}</b> · ${esc([x.from ? d(x.from) : '', x.to ? d(x.to) : ''].filter(Boolean).join(' → '))}
        <div class="jr-small">${esc(tr('Причина'))}: ${esc(x.reason)}</div>
        <div class="muted jr-small">${esc([x.by, ctx.dateTime(x.at)].filter(Boolean).join(' · '))}</div></li>`).join('')}</ol></details>`;
    }
    // Прошлые ошибки, которые ещё важны: последние 30 дней
    const recent = (c, data) => Date.parse(c.end || c.span.to) > Date.parse(data.now) - 30 * DAY;

    /** Строка карточки: список в технике, клиент, поиск */
    /** Бронь: что ещё нужно — коротко для строки списка («🚚 14:00 · 🪖 2») */
    /** Бронь с доставкой: так выбрано, а в старых бронях — есть адрес или цена доставки */
    const delivery = (x) => (x.handover ? x.handover === 'delivery' : Boolean(x.address || x.deliveryFee));
    function extrasShort(c) {
      const x = c.extras;
      if (!x) return '';
      return [delivery(x) ? `🚚${x.time ? ` ${x.time}` : ''}` : x.handover === 'pickup' ? `🏢${x.time ? ` ${x.time}` : ''}` : x.time ? `🕒 ${x.time}` : '', x.helmets ? `🪖 ${x.helmets}` : '', x.childSeat ? `👶 ${x.childSeat}` : ''].filter(Boolean).join(' ');
    }
    /** Адрес доставки: текст + «🗺 карта» (ссылка из адреса или поиск адреса в Google Maps) */
    function placeHtml(a) {
      const url = /https?:\/\/[^\s<>"']+/.exec(a)?.[0] || '';
      const text = url ? a.replace(url, ' ').replace(/\s+/g, ' ').trim() : a;
      const href = url || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a)}`;
      return `${esc(text)}${text ? ' ' : ''}<a href="${esc(href)}" target="_blank" rel="noopener">🗺 ${esc(tr('на карте'))}</a>`;
    }
    const CLIENT_PAY = { cash: 'Наличные', transfer: 'Перевод', usdt: 'USDT', card: 'Карта' };
    /** Бронь: строки карточки — цена за сутки, залог, как заплатит клиент, доставка (куда, во сколько, сколько), шлемы, детское кресло */
    function extrasRows(c) {
      const x = c.extras;
      if (!x) return [];
      // Ниже блок «🧮 Расчёт»: цены (сутки, залог, доставка, забор, шлемы) — там, тут не повторяем
      const calc = Boolean(c.calc);
      const fee = x.deliveryFee && !calc ? money(x.deliveryFee) : '';
      const place = [x.address ? placeHtml(x.address) : '', x.time ? `🕒 ${esc(x.time)}` : '', fee ? esc(fee) : ''].filter(Boolean).join(' · ');
      const back = x.returnPickup ? [x.returnTime ? `🕒 ${esc(x.returnTime)}` : '', calc ? '' : esc(x.returnFee ? money(x.returnFee) : tr('бесплатно'))].filter(Boolean).join(' · ') || '✓' : '';
      return [
        x.perDay && !calc ? [tr('Цена за сутки'), esc(money(x.perDay))] : null,
        x.deposit && !calc ? [tr('Залог'), esc(!x.depositCur || x.depositCur === 'THB' ? money(x.deposit) : x.depositCur === 'RUB' ? `${x.deposit} ₽` : `${{ USD: '$', EUR: '€' }[x.depositCur] || ''}${x.deposit}`)] : null,
        x.clientPay ? [tr('Клиент заплатит'), esc(tr(CLIENT_PAY[x.clientPay] || x.clientPay))] : null,
        delivery(x) ? [tr('Доставка'), place] : x.handover === 'pickup' ? [tr('Время выдачи'), `🏢 ${esc(tr('в офисе'))}${x.time ? ` · 🕒 ${esc(x.time)}` : ''}`] : x.time ? [tr('Время выдачи'), place] : null,
        back ? [tr('Забор техники'), back] : null,
        x.helmets && !calc ? [tr('Шлемы'), esc(String(x.helmets))] : null,
        x.childSeat ? [tr('Детское кресло'), esc(String(x.childSeat))] : null
      ].filter(Boolean);
    }

    function rowHtml(c, { withPlate = false } = {}) {
      const phase = phaseOf(c);
      const who = c.kind === 'service' ? c.what : c.client?.name || c.client?.phone || '';
      const sub = [datesText(c), who, c.kind === 'rent' ? tr('{n} дн.', { n: daysOf(c) }) : '', c.money?.in ? tr('оплачено {sum}', { sum: money(c.money.in) }) : '',
        c.free ? `🎁 ${tr('бесплатно')}` : '', c.past ? `📝 ${tr('внесена задним числом')}${c.past.price ? ` · ${money(c.past.price)}` : c.past.unknown ? ` · ${tr('цена не указана')}` : ''}` : '',
        extrasShort(c), withPlate ? `${c.model} · ${c.plate}` : ''].filter(Boolean).join(' · ');
      const links = [
        c.swapFrom ? `${tr('замена: из')} ${titleOf(c.swapFrom)}` : '', c.swapTo ? `${tr('замена: на')} ${titleOf(c.swapTo)}` : '',
        c.issuedTo ? `→ ${titleOf(c.issuedTo)}` : '', ...(c.bookings || []).map((b) => `${tr('из брони')} ${titleOf(b)}`),
        c.vehicles.length > 1 ? c.vehicles.map((v) => v.plate).join(' → ') : ''
      ].filter(Boolean).join(' · ');
      return `<div class="dl-row dl-row--${phase} dl-row--${c.kind}${worst(c) ? ` dl-row--${worst(c)}` : ''}" data-dl-open="${c.id}" role="button" tabindex="0">
        <span class="dl-ic dl-ic--${c.kind}">${ICON[c.kind]}</span>
        <span class="dl-row__main"><b>${esc(titleOf(c))}</b> <span class="muted">· ${esc(stateText(c))}</span>
          <span class="dl-row__sub">${esc(sub)}</span>${links ? `<span class="dl-row__sub">${esc(links)}</span>` : ''}
          ${(c.problems || []).map(problemHtml).join('')}</span>
        <span class="dl-go">›</span></div>`;
    }

    function listHtml(data) {
      const groups = { now: [], future: [], past: [] };
      for (const c of data.cards) groups[phaseOf(c)].push(c);
      groups.now.sort((a, b) => a.span.from.localeCompare(b.span.from));
      groups.future.sort((a, b) => a.span.from.localeCompare(b.span.from));
      groups.past.sort((a, b) => (b.end || b.span.to).localeCompare(a.end || a.span.to));
      const planBtn = ctx.mayOp?.('service') ? `<button type="button" class="link jr-small" data-dl-plan="${data.vehicleId}">🔧 ${esc(tr('В ремонт / ТО'))}</button>` : '';
      const plan = data.plan ? `<div class="dl-row dl-row--future dl-row--plan"><span class="dl-ic dl-ic--service">${ICON.service_plan}</span>
        <span class="dl-row__main"><b>${esc(tr('ТО по плану'))}</b><span class="dl-row__sub">${esc([d(data.plan.from), data.plan.km ? `${data.plan.km} km` : ''].filter(Boolean).join(' · '))}</span>${planBtn}</span></div>` : '';
      const ws = data.wsOnly.map((w) => `<div class="dl-row dl-row--ws"><span class="dl-ic">🗂</span>
        <span class="dl-row__main"><b>${esc(tr('Только в Автопрокате'))}: ${esc(ctx.statusName(w.kind))}</b><span class="dl-row__sub">${esc(`${d(w.from)} → ${d(w.to)}`)} · ${esc(tr('в портале на эти дни ничего'))}</span>
        ${w.kind === 'reserve' && ctx.canBook?.() ? `<button type="button" class="link jr-small" data-vh-planws="${data.vehicleId}:${w.from}:${w.to}">＋ ${esc(tr('Внести бронь в портал'))}</button>` : ''}
        ${w.kind === 'reserve' || (w.kind === 'rent' && w.active) ? ctx.wsiButton?.(data.plate, w.from) || '' : ''}</span></div>`).join('');
      const showAll = st.more.has(data.vehicleId);
      const past = showAll ? groups.past : groups.past.slice(0, PAST_SHOWN);
      const block = (title, html) => (html ? `<div class="dl-grp">${esc(title)}</div>${html}` : '');
      return `<div class="dl-list">
        ${block(tr('Сейчас'), groups.now.map((c) => rowHtml(c)).join(''))}
        ${block(tr('Впереди'), groups.future.map((c) => rowHtml(c)).join('') + plan + ws)}
        ${block(tr('Было'), past.map((c) => rowHtml(c)).join(''))}
        ${groups.past.length > PAST_SHOWN ? `<button type="button" class="link dl-more" data-dl-more="${data.vehicleId}">${esc(showAll ? tr('Свернуть') : tr('Показать ещё {n}', { n: groups.past.length - PAST_SHOWN }))}</button>` : ''}
      </div>`;
    }

    /** Лента дат: месяцы сверху, карточки — вагончиками по времени, «сегодня» — линией */
    function timeline(data) {
      const now = Date.parse(data.now);
      const items = [];
      for (const c of data.cards) {
        // Выданная бронь — внутри своей аренды (шаг «Бронь»), на ленте её не дублируем
        if (c.kind === 'booking' && c.state === 'issued') continue;
        // Часть на этой технике (аренда с заменой — на другой технике дальше или раньше)
        const mine = c.vehicles.filter((v) => v.vehicleId === data.vehicleId);
        const from = mine.length ? Math.min(...mine.map((v) => Date.parse(v.from))) : Date.parse(c.span.from);
        let to = mine.length ? Math.max(...mine.map((v) => Date.parse(v.to))) : Date.parse(c.span.to);
        // Не вернули в срок: вагончик — по договорённым датам, дальше до «сегодня» — красный хвост «просрочка»
        const planEnd = c.kind === 'rent' && c.overdueDays && c.planEnd ? Date.parse(c.planEnd) : null;
        const late = planEnd && planEnd > from && planEnd < to ? { from: planEnd, to } : null;
        if (late) to = planEnd;
        items.push({ c, from, to, late });
      }
      if (data.plan) items.push({ plan: data.plan, from: Date.parse(`${data.plan.from}T00:00:00+07:00`), to: Date.parse(`${data.plan.from}T00:00:00+07:00`) + DAY });
      for (const w of data.wsOnly) items.push({ ws: w, from: Date.parse(`${w.from}T00:00:00+07:00`), to: Date.parse(`${w.to}T00:00:00+07:00`) + DAY });
      const minFrom = Math.max(Math.min(now - 45 * DAY, ...items.map((x) => x.from)), now - 400 * DAY);
      const maxTo = Math.max(now + 40 * DAY, ...items.map((x) => x.to));
      const start = monthStart(minFrom);
      const end = monthStart(maxTo, 1);
      const x = (t) => Math.round(((t - start) / DAY) * PX_DAY);
      const width = x(end);
      // Дорожки: вагончик не наезжает на соседний (подпись видна целиком)
      const lanes = [];
      // Вагончик — строго по датам; короткому подпись — рядом с ним (место на дорожке под подпись занято).
      // Подпись не переходит линию «сегодня»: у прошедшего вагончика, если справа она зашла бы за «сегодня», — слева
      const today = x(now);
      const placed = items.filter((it) => (it.late?.to || it.to) > start).map((it) => {
        const left = Math.max(0, x(it.from));
        const w = Math.max(x(it.to) - left, 6);
        const narrow = w < MIN_W;
        const ended = (it.late?.to || it.to) <= now;
        const lblLeft = narrow && ended && left + w + 4 + MIN_W > today && left - 4 - MIN_W >= 0;
        const tail = it.late ? x(it.late.to) : 0;
        const from = lblLeft ? left - 4 - MIN_W : left;
        const right = Math.max(left + (narrow && !lblLeft ? w + 4 + MIN_W : w), tail);
        return { ...it, left, w, narrow, lblLeft, span: [from, right] };
      }).sort((a, b) => a.span[0] - b.span[0]).map((it) => {
        let lane = lanes.findIndex((r) => r + 6 <= it.span[0]);
        if (lane < 0) { lane = lanes.length; lanes.push(0); }
        lanes[lane] = it.span[1];
        return { ...it, lane };
      });
      const months = [];
      for (let m = start; m < end; m = monthStart(m, 1)) {
        const label = (new Date(m + BKK).getUTCMonth() === 0 || months.length === 0 ? fmtMonthY : fmtMonth).format(new Date(m));
        months.push(`<div class="dl-month" style="left:${x(m)}px">${esc(label)}</div>`);
      }
      const blocks = placed.map((it) => {
        const top = HEAD_H + it.lane * LANE_H;
        const box = `left:${it.left}px;width:${it.w}px;top:${top}px;--lw:${MIN_W}px;--bw:${it.w}px`;
        const nw = it.narrow ? ` dl-blk--narrow${it.lblLeft ? ' dl-blk--lbl-left' : ''}` : '';
        if (it.plan) {
          const act = ctx.mayOp?.('service') ? ` data-dl-plan="${data.vehicleId}"` : '';
          const tag = act ? 'button type="button"' : 'div';
          return `<${tag} class="dl-blk dl-blk--plan${nw}${act ? ' dl-blk--act' : ''}"${act} style="${box}" title="${esc(tr('ТО по плану'))}"><b>${ICON.service_plan} ${esc(tr('ТО по плану'))}</b><small>${esc(d(it.plan.from))}</small>${act ? `<small class="dl-blk__act">🔧 ${esc(tr('В ремонт / ТО'))}</small>` : ''}</${act ? 'button' : 'div'}>`;
        }
        if (it.ws) {
          // Бронь только в Автопрокате — кнопкой «Внести бронь в портал» (форма брони с этой техникой и датами)
          const act = it.ws.kind === 'reserve' && ctx.canBook?.() ? ` data-vh-planws="${data.vehicleId}:${it.ws.from}:${it.ws.to}"` : '';
          const tag = act ? 'button type="button"' : 'div';
          return `<${tag} class="dl-blk dl-blk--ws${nw}${act ? ' dl-blk--act' : ''}"${act} style="${box}" title="${esc(tr('в портале на эти дни ничего'))}"><b>${esc(tr('Автопрокат'))} · ${esc(ctx.statusName(it.ws.kind))}</b><small>${esc(`${d(it.ws.from)} → ${d(it.ws.to)}`)}</small>${act ? `<small class="dl-blk__act">＋ ${esc(tr('Внести бронь в портал'))}</small>` : ''}</${act ? 'button' : 'div'}>`;
        }
        const c = it.c;
        const who = c.kind === 'service' ? c.what : c.client?.name || c.client?.phone || '';
        const bad = worst(c);
        const tip = [titleOf(c), stateText(c), datesText(c), who, c.free ? `🎁 ${tr('бесплатно')}` : ''].filter(Boolean).join(' · ');
        // Просрочка: от договорённого конца до «сегодня» — красная штриховка с числом дней
        const late = it.late ? `<button type="button" class="dl-late" data-dl-open="${c.id}" style="left:${it.left + it.w}px;width:${Math.max(x(it.late.to) - it.left - it.w, 4)}px;top:${top}px"
          title="${esc(tr('просрочка {n} дн.', { n: c.overdueDays }))}"><span>${esc(tr('просрочка {n} дн.', { n: c.overdueDays }))}</span></button>` : '';
        return `<button type="button" class="dl-blk dl-blk--${c.kind} dl-blk--${phaseOf(c)}${nw}${bad ? ` dl-blk--${bad}` : ''}${c.state === 'cancelled' ? ' dl-blk--off' : ''}" data-dl-open="${c.id}"
          style="${box}" title="${esc(tip)}">
          <b>${bad === 'bad' ? '⛔ ' : bad === 'warn' ? '⚠️ ' : ''}${ICON[c.kind]} ${esc(noOf(c))}${c.free ? ' 🎁' : ''}</b><span>${esc(who || stateText(c))}</span><small>${esc(datesText(c))}${c.free ? ` · ${esc(tr('бесплатно'))}` : ''}</small></button>${late}`;
      }).join('');
      const height = HEAD_H + Math.max(1, lanes.length) * LANE_H + 4;
      // Ошибки — списком под лентой (по карточкам, с переходом)
      const errs = data.cards.filter((c) => (c.problems || []).some((p) => p.level !== 'info') && (phaseOf(c) !== 'past' || recent(c, data)));
      return `<div class="dl-line" data-dl-line="${data.vehicleId}" data-dl-today="${x(now)}">
          <div class="dl-track" style="width:${width}px;height:${height}px">${months.join('')}
            <div class="dl-today" style="left:${x(now)}px"><span>${esc(tr('сегодня'))}</span></div>${blocks}</div></div>
        <div class="dl-legend"><span class="dl-key dl-key--past"></span>${esc(tr('было'))} <span class="dl-key dl-key--now"></span>${esc(tr('сейчас'))} <span class="dl-key dl-key--future"></span>${esc(tr('впереди'))}
          · ${ICON.rent} ${esc(tr('аренда'))} · ${ICON.booking} ${esc(tr('бронь'))} · ${ICON.service} ${esc(tr('сервис'))}</div>
        ${errs.length ? `<div class="dl-errs">${errs.map((c) => `<div class="dl-errs__row"><button type="button" class="link" data-dl-open="${c.id}">${esc(titleOf(c))}</button>
          ${(c.problems || []).filter((p) => p.level !== 'info').map(problemHtml).join('')}</div>`).join('')}</div>` : ''}`;
    }

    /** После отрисовки «Парка»: загрузить разделы, ленту — к «сегодня» (или туда, где её оставили) */
    function afterRender() {
      for (const box of document.querySelectorAll('[data-dl-veh]')) {
        const id = Number(box.dataset.dlVeh);
        const have = st.byVeh.get(id);
        if (!have || Date.now() - have.at > STALE_MS) load(id);
      }
      for (const line of document.querySelectorAll('[data-dl-line]')) placeLine(line);
    }
    /** Лента — к «сегодня» (или туда, где её оставили); запоминать прокрутку */
    function placeLine(line) {
      const id = Number(line.dataset.dlLine);
      const saved = st.scroll.get(id);
      line.scrollLeft = saved !== undefined ? saved : Math.max(0, Number(line.dataset.dlToday) - line.clientWidth * 0.62);
      if (line.dataset.dlBound) return;
      line.dataset.dlBound = '1';
      line.addEventListener('scroll', () => st.scroll.set(id, line.scrollLeft), { passive: true });
    }

    async function load(vehicleId) {
      if (st.loading.has(vehicleId)) return;
      st.loading.add(vehicleId);
      try {
        const data = await api(`/deals?vehicleId=${vehicleId}`);
        st.byVeh.set(vehicleId, { data, at: Date.now() });
        st.failed.delete(vehicleId);
      } catch {
        st.failed.add(vehicleId);
      }
      st.loading.delete(vehicleId);
      for (const box of document.querySelectorAll(`[data-dl-veh="${vehicleId}"]`)) {
        const have = st.byVeh.get(vehicleId);
        box.innerHTML = have ? sectionInner(have.data) : sectionLoading(vehicleId);
      }
      afterRenderLines(vehicleId);
    }
    function afterRenderLines(vehicleId) {
      for (const line of document.querySelectorAll(`[data-dl-line="${vehicleId}"]`)) placeLine(line);
    }
    const forget = () => { st.byVeh.clear(); };

    /** Клик по полосе календаря: открыть карточку этой техники, которая больше всего совпадает по датам */
    async function openAt(vehicleId, kind, from, to) {
      const have = st.byVeh.get(vehicleId);
      if (!have || Date.now() - have.at > STALE_MS) await load(vehicleId);
      const data = st.byVeh.get(vehicleId)?.data;
      if (!data?.cards) return false;
      const k = kind === 'reserve' ? 'booking' : kind;
      const a = Date.parse(from);
      const b = Date.parse(to) || a + 86400000;
      if (!Number.isFinite(a)) return false;
      let best = null;
      let bestOv = -Infinity;
      for (const c of data.cards) {
        if (c.kind !== k) continue;
        for (const v of c.vehicles || []) {
          if (v.vehicleId !== vehicleId) continue;
          const vf = Date.parse(v.from);
          const vt = Date.parse(v.to) || Date.now();
          const ov = Math.min(b, vt) - Math.max(a, vf);
          if (ov > bestOv) { bestOv = ov; best = c; }
        }
      }
      // Совсем не пересекаются (больше суток зазора) — это не та карточка
      if (!best || bestOv < -86400000) return false;
      open(best.id);
      return true;
    }

    /** Карточки клиента — блок в CRM */
    function clientBlock(list) {
      if (!list?.length) return '';
      return `<section class="card fin-sec dl-client"><h3>${esc(tr('Брони и аренды'))}</h3><div class="dl-list">${list.map((c) => rowHtml(c, { withPlate: true })).join('')}</div></section>`;
    }

    /* ------------------------------------------------------- Окно карточки */

    function dialogEl() {
      let dlg = document.getElementById('dl-dialog');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'dl-dialog';
        dlg.className = 'sheet dl-sheet';
        document.body.append(dlg);
        dlg.addEventListener('close', () => { st.card = null; st.stack = []; st.edit = false; st.prefill = null; st.delOpen = false; st.cxOpen = false; st.past = null; });
      }
      return dlg;
    }

    /** Открыть карточку: id или номер («А-0412»); push — из другой карточки (кнопка «‹») */
    async function open(ref, { push = false } = {}) {
      const dlg = dialogEl();
      if (push && st.card) st.stack.push(st.card.id);
      else if (!push) st.stack = [];
      st.edit = false;
      st.prefill = null;
      st.freeOpen = false;
      st.agOpen = false;
      st.delOpen = false;
      st.cxOpen = false;
      st.msg = null;
      dlg.innerHTML = `<div class="sheet__body"><div class="muted">${esc(tr('Загружаю…'))}</div></div>`;
      if (!dlg.open) dlg.showModal();
      try {
        const q = typeof ref === 'object' && ref.no ? `no=${encodeURIComponent(ref.no)}` : `id=${encodeURIComponent(ref)}`;
        const data = await api(`/deal?${q}`);
        st.card = data.card;
        st.canEdit = data.canEdit;
        st.canFix = Boolean(data.canFix);
        st.canMoney = data.canMoney;
        paint();
      } catch (err) {
        dlg.innerHTML = `<div class="sheet__body"><div class="sheet__head"><h2>${esc(tr('Карточка'))}</h2>
          <button type="button" class="icon-btn icon-btn--plain" data-dl-close aria-label="×">×</button></div>
          <p class="warn">${esc(err.status === 404 ? tr('Карточка не найдена') : tr('Не удалось загрузить карточку'))}</p></div>`;
      }
    }

    /**
     * Кнопка карточки без открытия окна — «🔑 Выдать» / «↩️ Принять» с «🏠 Мой день»: карточку берём
     * с сервера и делаем то же, что её кнопка (форма выдачи с данными брони, форма возврата).
     */
    async function act(id, a) {
      const data = await api(`/deal?id=${encodeURIComponent(id)}`);
      st.card = data.card;
      st.canEdit = data.canEdit;
      st.canFix = Boolean(data.canFix);
      st.canMoney = data.canMoney;
      st.edit = false;
      doAct(a);
    }

    /** «✖ Отменить» с карточки табло: карточка брони сразу на вопросе «почему отменяем» */
    async function cancel(id) {
      await open(id);
      if (st.card?.ops?.canCancel) doAct('cancel');
      else if (st.card?.cancel) {
        doAct('cancel_group');
        // Вопрос — под деньгами: на телефоне сразу прокручиваем к нему
        dialogEl().querySelector('[data-dl-cx]')?.scrollIntoView({ block: 'center' });
      }
    }

    function paint() {
      const dlg = dialogEl();
      const keep = dlg.querySelector('.sheet__body')?.scrollTop || 0;
      dlg.innerHTML = cardHtml(st.card);
      if (keep) dlg.querySelector('.sheet__body').scrollTop = keep;
    }

    /** Шаги карточки: что уже было, где сейчас, что впереди */
    function stepsOf(c) {
      const s = [];
      if (c.kind === 'rent') {
        for (const b of c.bookings || []) s.push({ t: tr('Бронь'), sub: noOf(b), done: true, open: b.id });
        if (c.swapFrom) s.push({ t: tr('Замена'), sub: `${tr('из')} ${noOf(c.swapFrom)}`, done: true, open: c.swapFrom.id });
        s.push({ t: tr('Выдача'), sub: d(c.start), done: true });
        const ext = (c.history || []).filter((h) => h.kind === 'extension' || h.kind === 'p_extend').length;
        if (ext) s.push({ t: tr('Продление'), sub: `×${ext}`, done: true });
        for (const sw of c.swaps || []) if (sw.mode === 'continue') s.push({ t: tr('Замена'), sub: `${sw.from} → ${sw.to}`, done: true });
        if (c.swapTo) s.push({ t: tr('Замена'), sub: `→ ${noOf(c.swapTo)}`, done: true, open: c.swapTo.id });
        else s.push({ t: tr('Возврат'), sub: c.end ? d(c.end) : c.until ? d(c.until) : '?', done: Boolean(c.end), cur: !c.end, bad: c.state === 'overdue' });
      } else if (c.kind === 'booking') {
        s.push({ t: tr('Бронь'), sub: d(c.start), done: true });
        if (c.money?.prepaid > 0) s.push({ t: tr('Предоплата'), sub: money(c.money.prepaid), done: true });
        if (c.state === 'cancelled') s.push({ t: tr('Отменена'), sub: d(c.end), done: true, bad: true });
        else if (c.state === 'issued') {
          s.push({ t: tr('Выдача'), sub: d(c.end || c.from), done: true });
          if (c.issuedTo) s.push({ t: `→ ${tr('Аренда')}`, sub: noOf(c.issuedTo), done: true, open: c.issuedTo.id });
        } else {
          s.push({ t: tr('Выдача'), sub: c.noDates ? tr('даты не указаны') : d(c.from), cur: true, bad: c.state === 'missed' || (c.problems || []).some((p) => p.code === 'not_issued') });
          s.push({ t: `→ ${tr('Аренда')}`, sub: '' });
        }
      } else {
        s.push({ t: tr('В ремонт'), sub: c.start ? d(c.start) : '?', done: true });
        s.push({ t: tr('Готово'), sub: c.end ? d(c.end) : c.until ? `${tr('до')} ${d(c.until)}` : '', done: Boolean(c.end), cur: !c.end });
      }
      return `<ol class="dl-steps">${s.map((x) => `<li class="${x.done ? 'is-done' : ''}${x.cur ? ' is-cur' : ''}${x.bad ? ' is-bad' : ''}">
        ${x.open ? `<button type="button" class="link" data-dl-open="${x.open}">` : '<span>'}<b>${esc(x.t)}</b>${x.sub ? `<small>${esc(x.sub)}</small>` : ''}${x.open ? '</button>' : '</span>'}</li>`).join('')}</ol>`;
    }

    /** Причины отмены брони (код с сервера → подпись) */
    const CX_REASON = { gone: '🙈 Клиент пропал (не вышел на связь)', refused: 'Клиент отказался', ours: 'Мы отменили', other: 'Другое' };
    const HIST = {
      issue: 'Выдача (отчёт группы)', p_rent: 'Аренда (портал)', p_extend: 'Продление (портал)', extension: 'Продление', payment: 'Оплата', pickup_task: 'Забрать технику',
      changed: 'Замена техники', swap_in: 'Замена: выдана эта техника', end_return: 'Возврат', end_p_free: 'Возврат (портал)', end_changed: 'Замена: эту технику сдали',
      end_issue: 'Закрыта следующей выдачей (возврат не отмечен)', end_p_rent: 'Закрыта следующей выдачей (возврат не отмечен)',
      booked: 'Бронь', issued: 'Бронь выдана', cancelled: 'Бронь отменена',
      repair_in: 'В ремонт', repair_out: 'Из ремонта', p_service: 'Статус «В ремонте»', p_free: 'Статус «Свободна»',
      p_past: 'Прошлая аренда внесена (портал)'
    };
    function historyHtml(c) {
      if (!c.history?.length) return '';
      return `<details class="dl-hist" open><summary>${esc(tr('История'))}</summary><ol>${c.history.map((h) => {
        const extra = [h.to && ['extension', 'p_rent', 'p_extend', 'issue', 'payment'].includes(h.kind) ? `${tr('до')} ${d(h.to)}` : '', h.from && h.kind === 'booked' ? `${d(h.from)} → ${d(h.to)}` : '',
          h.code && CX_REASON[h.code] ? tr(CX_REASON[h.code]) : '', h.note, c.vehicles.length > 1 && h.plate ? h.plate : '', h.by, h.src === 'group' ? tr('отчёт группы') : ''].filter(Boolean).join(' · ');
        return `<li>${esc(ctx.dateTime(h.at))} · <b>${esc(tr(HIST[h.kind] || h.kind))}</b>${extra ? ` · ${esc(extra)}` : ''}</li>`;
      }).join('')}</ol></details>`;
    }

    const DOC = { contract: '📄', addendum: '📎', photos: '📷', return: '↩️', receipt: '🧾' };
    const DOC_NAME = { addendum: 'Дополнение', photos: 'Фото при выдаче', return: 'Акт возврата', receipt: 'Квитанция' };
    function docsHtml(c) {
      if (!c.contract) return '';
      const can = ctx.canDocs();
      const chip = (id, icon, text) => (can ? `<button type="button" class="dl-doc" data-dl-doc="${id}">${icon} ${esc(text)}</button>` : `<span class="dl-doc">${icon} ${esc(text)}</span>`);
      return `<div class="dl-block"><b>${esc(tr('Договор и документы'))}</b><div class="dl-docs">
        ${chip(c.contract.id, DOC.contract, `${tr('Договор')} ${c.contract.number}`)}
        ${(c.contract.docs || []).map((x) => chip(c.contract.id, DOC[x.kind] || '📄', `${tr(DOC_NAME[x.kind] || x.kind)} ${x.number}`)).join('')}</div></div>`;
    }

    function moneyHtml(c) {
      const m = c.money;
      if (!m) return '';
      const tile = (label, value, cls = '') => (value ? `<div class="dl-m${cls ? ` ${cls}` : ''}">${esc(tr(label))}<b>${esc(value)}</b></div>` : '');
      let tiles = '';
      if (c.kind === 'rent') {
        tiles = tile('Сумма', m.total ? money(m.total) : '') + tile('Оплачено', m.in ? money(m.in) : '') + tile('Долг', m.debt > 50 ? money(m.debt) : '', 'dl-m--bad')
          + tile('Залог взят', m.depositIn ? money(m.depositIn) : '') + tile('Залог вернули', m.depositOut ? money(m.depositOut) : '') + tile('Скидка', m.discount ? `−${money(m.discount)}` : '')
          + tile('Вернули клиенту', m.out && m.out !== m.depositOut ? money(m.out - m.depositOut) : '');
      } else if (c.kind === 'booking') {
        tiles = tile('Сумма брони', m.total ? money(m.total) : '') + tile('Предоплата', m.prepaid ? money(m.prepaid) : '');
      } else tiles = tile('Расходы', m.expenses ? money(m.expenses) : '');
      const items = (m.items || []).map((x) => `<li><span class="${x.thb < 0 ? 'vh-pay--out' : 'vh-pay--in'}">${x.thb < 0 ? '−' : '+'}${esc(money(Math.abs(x.thb)))}</span>
        · ${esc(ctx.dateTime(x.at))}${x.category === 'deposit' ? ` · ${esc(tr('залог'))}` : ''}${x.method ? ` · ${esc(x.method)}` : ''}${x.who ? ` · ${esc(x.who)}` : ''}${x.note ? ` · ${esc(x.note)}` : ''}${x.src === 'group' ? ` · ${esc(tr('отчёт группы'))}` : ''}${x.twin?.counted ? ` · ✓ ${esc(tr(TWIN_NOTE[x.twin.part] || 'подтверждает отчёт группы'))}` : ''}</li>`).join('');
      return `<div class="dl-block"><b>💰 ${esc(tr('Деньги'))}</b>
        ${tiles ? `<div class="dl-money">${tiles}</div>` : `<div class="muted jr-small">${esc(tr('Оплат по этой карточке нет.'))}</div>`}
        ${items ? `<details class="dl-pays"><summary>${esc(tr('Оплаты: {n}', { n: m.items.length }))}</summary><ol class="vh-paylist">${items}</ol></details>` : ''}</div>`;
    }

    /* ------------------------------------------- Сверка аренды и «Бесплатно» */

    const R_SRC = { contract: 'по договору', contract_free: 'бесплатно по договору (скидка)', group: 'по отчёту в группе', booking: 'по сумме брони', tariff: 'по тарифу', ws: 'по кассе Автопроката', past: 'по прошлой аренде (внесено вручную)', past_free: 'бесплатно (прошлая аренда)', unknown: 'цена неизвестна' };
    const R_PRICE = { no_contract: 'договора нет', no_price: 'в договоре нет цены' };
    const R_REASON = { partner: 'Партнёр', friend: 'Друг, знакомый', test_drive: 'Тест-драйв', own: 'Своя поездка', other: 'Другое' };
    const R_STATUS = { none: '🔴 Аренда была, денег нет', part: '🟠 Частично или оплатят при возврате', paid: '🟢 Оплачено', free: '⚪ Бесплатно' };

    /** Откуда сумма (не по договору — пометка всем), сколько записано, «Бесплатно» с причиной */
    function reconHtml(c) {
      const r = c.recon;
      if (!r) return '';
      const e = r.expected || {};
      const f = r.free;
      const out = [];
      if (e.price) out.push(`<div class="dl-recon__flag">⚠ ${esc(tr(R_PRICE[e.price]))} — ${esc(tr('сумму считаем {src}', { src: tr(R_SRC[e.src] || e.src) }))}</div>`);
      if (e.thb != null && r.received != null) {
        const tariff = e.src === 'tariff' && e.days ? ` (${tr('{n} дн. × {p}', { n: e.days, p: money(e.perDay) })})` : '';
        out.push(`<div>${esc(tr('Должны были'))}: <b>${esc(money(e.thb))}</b> <span class="muted jr-small">${esc(tr(R_SRC[e.src] || e.src))}${esc(tariff)}</span>
          · ${esc(tr('записано'))}: <b>${esc(money(r.received))}</b>${r.fromWs ? ` <span class="muted jr-small">${esc(tr('из кассы Автопроката'))}${r.fromWs < r.received ? `: ${esc(money(r.fromWs))}` : ''}</span>` : ''}</div>`);
        if (r.status) out.push(`<div class="jr-small">${esc(tr(R_STATUS[r.status]))}</div>`);
      }
      if (f) {
        out.push(`<div class="jr-small">${f.approved ? '⚪' : '⏳'} ${esc(tr('Бесплатно'))}: ${esc(tr(R_REASON[f.reason] || f.reason))}${f.comment ? ` — ${esc(f.comment)}` : ''}
          <span class="muted">· ${esc(tr('отметил(а) {name}', { name: f.by }))}${f.approved ? (f.approvedBy && f.approvedBy !== f.by ? `, ${esc(tr('подтвердил(а) {name}', { name: f.approvedBy }))}` : '') : ` · ${esc(tr('ждёт подтверждения'))}`}</span></div>`);
      }
      const btns = [
        r.canFree && !st.freeOpen ? `<button type="button" class="btn btn--small" data-dl-freeopen>⚪ ${esc(tr('Бесплатно…'))}</button>` : '',
        r.canApprove ? `<button type="button" class="btn btn--small btn--primary" data-dl-freeapprove>✓ ${esc(tr('Подтвердить'))}</button>` : '',
        r.canRemove ? `<button type="button" class="btn btn--small" data-dl-freeremove>✖ ${esc(tr('Снять «Бесплатно»'))}</button>` : ''
      ].join('');
      if (btns) out.push(`<div class="dl-acts">${btns}</div>`);
      if (r.canFree && st.freeOpen) {
        out.push(`<form class="dl-form" data-dl-free novalidate>
          <label class="field"><span>${esc(tr('Почему бесплатно?'))}</span><select class="search" name="reason" required><option value=""></option>
            ${Object.keys(R_REASON).map((k) => `<option value="${k}">${esc(tr(R_REASON[k]))}</option>`).join('')}</select></label>
          <label class="field"><span>${esc(tr('Комментарий (кто, зачем)'))}</span><input class="search" name="comment" maxlength="300" autocomplete="off"></label>
          <div class="vh-actions"><button type="submit" class="btn btn--small btn--primary"${st.saving ? ' disabled' : ''}>${esc(tr('Сохранить'))}</button>
            <button type="button" class="btn btn--small" data-dl-freeclose>${esc(tr('Отмена'))}</button></div>
        </form>`);
      }
      if (!out.length) return '';
      return `<div class="dl-block dl-recon"><b>🔎 ${esc(tr('Сверка аренды'))}</b>${out.join('')}</div>`;
    }

    /* ------------------------------------------------- Бронь «от агента» */

    const AG_HOW = {
      portal: 'сам(а) в портале', manual: 'отметил(а) {by}', answer: 'отметил(а) {by}', name: 'по имени в отчёте группы',
      phone: 'по номеру в отчёте группы', group: 'ответ в рабочей группе'
    };
    const agHow = (a) => (a.viaBooking ? tr('по брони') : tr(AG_HOW[a.how] || '', { by: a.by || '—' }));

    /** Строка «Агент»: кто записан; «Не агент»; кнопка «🤝 От агента» */
    function agentRow(c) {
      const a = c.agent;
      if (!a || a.state === 'ask') return null;
      if (a.state === 'set') {
        const btns = a.canRemove && !a.viaBooking && !st.agOpen
          ? ` <button type="button" class="link jr-small" data-dl-agopen>${esc(tr('Изменить'))}</button> · <button type="button" class="link jr-small" data-dl-agent="none">${esc(tr('Снять'))}</button>` : '';
        return [tr('Агент'), `🤝 <b>${esc(a.name)}</b> <span class="muted jr-small">· ${esc(agHow(a))}</span>${btns}`];
      }
      const was = a.how ? `<span class="muted jr-small">${esc(tr('Не от агента'))}${a.by ? ` · ${esc(a.by)}` : ''}</span> ` : '';
      if (!a.canSet) return was ? [tr('Агент'), was] : null;
      return [tr('Агент'), `${was}${st.agOpen ? '' : `<button type="button" class="link" data-dl-agopen>🤝 ${esc(tr('От агента…'))}</button>`}`];
    }

    /** Вопрос «Чья бронь?» и выбор агента */
    function agentBlock(c) {
      const a = c.agent;
      if (!a) return '';
      const ask = a.state === 'ask';
      if (!ask && !st.agOpen) return '';
      const editable = a.state === 'set' ? a.canRemove : a.canSet;
      const head = ask
        ? `<div>❔ <b>${esc(tr('Чья бронь?'))}</b> ${esc(a.hint ? tr('В отчёте написано «Agent {hint}», такого агента нет.', { hint: a.hint }) : tr('В отчёте написано «Agent» без имени.'))}</div>`
        : `<div><b>🤝 ${esc(tr('Чья бронь?'))}</b> <span class="muted jr-small">${esc(tr('Агенту засчитается комиссия, бронь появится в его кабинете.'))}</span></div>`;
      if (!editable) return `<div class="dl-block dl-agent${ask ? ' dl-agent--ask' : ''}">${head}<div class="muted jr-small">${esc(tr('Выбрать агента может менеджер, владелец или админ.'))}</div></div>`;
      const chips = a.agents.length
        ? a.agents.map((g) => `<button type="button" class="chip" data-dl-agent="${g.id}"${st.saving ? ' disabled' : ''}>🤝 ${esc(g.name)}</button>`).join('')
        : `<span class="muted jr-small">${esc(tr('Агентов с кабинетом нет: в «Доступах» у агента выберите его источник из «Маркетинга».'))}</span>`;
      const no = ask ? `<button type="button" class="chip" data-dl-agent="none"${st.saving ? ' disabled' : ''}>✖ ${esc(tr('Не агент'))}</button>` : '';
      const cancel = st.agOpen ? `<button type="button" class="link jr-small" data-dl-agclose>${esc(tr('Отмена'))}</button>` : '';
      return `<div class="dl-block dl-agent${ask ? ' dl-agent--ask' : ''}">${head}<div class="dl-agent__pick">${chips}${no}</div>${cancel}</div>`;
    }

    /** Записать на агента / «Не агент» / снять — и карточку заново */
    async function agentAct(value) {
      const a = st.card?.agent;
      if (!a) return;
      if (value === 'none' && a.state === 'set' && !window.confirm(tr('Снять агента {name} с этой брони? Комиссия по ней ему не засчитается.', { name: a.name }))) return;
      if (value !== 'none') {
        const g = a.agents.find((x) => String(x.id) === String(value));
        if (!g || !window.confirm(tr('Записать эту бронь на агента {name}? Ему засчитается комиссия.', { name: g.name }))) return;
      }
      st.saving = true;
      paint();
      try {
        await api('/deal/agent', { body: { id: st.card.id, agent: value === 'none' ? 'none' : Number(value) } });
        st.agOpen = false;
        st.msg = null;
      } catch (err) {
        const text = { no_cabinet: 'У этого агента нет кабинета: в «Доступах» выберите его источник из «Маркетинга».', read_only: 'Снять или поменять агента может только владелец или админ.', unknown_agent: 'Агент не найден — обновите страницу.' }[err.code];
        st.msg = { kind: 'error', text: tr(text || 'Не сохранилось: {e}', { e: err.code || err.message }) };
      }
      st.saving = false;
      try { const data = await api(`/deal?id=${st.card.id}`); st.card = data.card; } catch { /* покажем прежнюю */ }
      paint();
    }

    /** «Бесплатно»: отметить, подтвердить, снять — и карточку заново (сумма и статус) */
    async function freeAct(path, body) {
      st.saving = true;
      paint();
      try {
        await api(path, { body: { key: st.card.recon.key, ...body } });
        st.freeOpen = false;
        st.msg = null;
      } catch (err) {
        const text = { need_comment: 'Для «Другое» напишите, почему бесплатно.', bad_reason: 'Выберите причину.', owner_or_admin_only: 'Это может только владелец или админ.' }[err.code];
        st.msg = { kind: 'error', text: tr(text || 'Не сохранилось: {e}', { e: err.code || err.message }) };
      }
      st.saving = false;
      try { const data = await api(`/deal?id=${st.card.id}`); st.card = data.card; } catch { /* покажем прежнюю */ }
      paint();
    }

    function swapsHtml(c) {
      if (!c.swaps?.length) return '';
      return `<div class="dl-block"><b>🔁 ${esc(tr('Замена техники'))}</b>${c.swaps.map((sw) => `<div class="dl-swap">
        <div>${esc(`${sw.from} → ${sw.to}`)} · ${esc(d(sw.at))}</div>
        ${st.canEdit ? `<div class="dl-swap__btns">
          <button type="button" class="chip" data-dl-swap="${sw.id}:continue" aria-pressed="${sw.mode === 'continue'}">${esc(tr('Та же аренда'))}</button>
          <button type="button" class="chip" data-dl-swap="${sw.id}:new" aria-pressed="${sw.mode === 'new'}">${esc(tr('Новая аренда'))}</button></div>`
          : `<div class="muted jr-small">${esc(tr(sw.mode === 'new' ? 'Новая аренда' : 'Та же аренда'))}</div>`}
        <div class="muted jr-small">${esc(tr(sw.mode === 'new' ? 'После замены — новая аренда со своим номером.' : 'Аренда продолжается на новой технике: одна карточка у обеих машин.'))}</div></div>`).join('')}</div>`;
    }

    function editHtml(c) {
      const e = c.edit;
      // Даты и клиента правят владелец, админ и менеджеры
      if (!e || !st.canFix) return '';
      if (!st.edit) return '';
      const isRent = e.kind === 'rent';
      // «Верно: Автопрокат» по датам брони — даты уже из Автопроката
      const pre = st.prefill || {};
      return `<form class="dl-form" data-dl-form novalidate>
        <div class="dl-form__row">
          <label class="field"><span>${esc(tr(isRent ? 'Выдана' : 'С'))}</span><input class="search" type="date" name="from" value="${esc(pre.from || e.from || '')}"></label>
          <label class="field"><span>${esc(tr(isRent ? 'Вернуть' : 'По'))}</span><input class="search" type="date" name="to" value="${esc(pre.to || e.to || '')}"></label>
        </div>
        ${pre.from ? `<p class="muted jr-small">${esc(tr(pre.open ? 'Даты из Автопроката. Там бронь идёт дальше {date} — проверьте дату окончания.' : 'Даты из Автопроката — проверьте и сохраните.', { date: d(pre.to) }))}</p>` : ''}
        ${isRent && e.open ? `<label class="mk-check"><input type="checkbox" name="returned"> ${esc(tr('Уже вернули (дата возврата — «Вернуть»)'))}</label>` : ''}
        <div class="dl-form__row">
          <label class="field"><span>${esc(tr('Клиент'))}</span><input class="search" name="clientName" value="${esc(c.client?.name || '')}" autocomplete="off"></label>
          <label class="field"><span>${esc(tr('Телефон'))}</span><input class="search" name="clientPhone" value="${esc(c.client?.phone || '')}" inputmode="tel" autocomplete="off"></label>
        </div>
        ${e.src === 'group' ? `<p class="muted jr-small">${esc(tr('Запись из отчёта группы: правка ложится поверх, сам отчёт не меняется.'))}</p>` : ''}
        <div class="vh-actions"><button type="submit" class="btn btn--small btn--primary"${st.saving ? ' disabled' : ''}>${esc(tr('Сохранить'))}</button>
          <button type="button" class="btn btn--small" data-dl-editclose>${esc(tr('Отмена'))}</button></div>
      </form>`;
    }

    /* ---------------------------------------------- Этап 2: кнопки действий */

    /** Что можно сделать с карточкой сейчас — готовые формы «＋ Операция», договор, «Операции» */
    function actionsHtml(c) {
      const may = (kind) => Boolean(ctx.mayOp?.(kind));
      const btn = (act, icon, label, cls = '') => `<button type="button" class="btn btn--small${cls}" data-dl-act="${act}">${icon} ${esc(tr(label))}</button>`;
      const b = [];
      if (c.kind === 'rent') {
        if (c.state === 'active' || c.state === 'overdue') {
          if (may('return')) b.push(btn('return', '↩️', 'Принять возврат', ' btn--primary'));
          // В Автопрокате продлили — «Внести продление» с датой из Автопроката, иначе обычное «Продлить»
          if (c.wsExtended && may('extend')) b.push(btn('extend_ws', '📅', 'Внести продление', ' btn--primary'));
          else if (c.contract && may('extend')) b.push(btn('extend', '📅', 'Продлить'));
          if (c.contract && may('swap')) b.push(btn('swap', '🔁', 'Замена техники'));
          if (may('income')) b.push(btn('income', '💰', 'Оплата'));
        } else if (c.depositHeld && may('deposit_refund')) b.push(btn('deposit_refund', '💵', 'Вернуть залог', ' btn--primary'));
      } else if (c.kind === 'booking' && ['planned', 'waiting', 'missed'].includes(c.state)) {
        if (ctx.canIssue?.()) b.push(btn('issue', '🔑', 'Выдать', ' btn--primary'));
        if (c.ops?.canEdit) b.push(btn('other', '🔁', 'Другая машина'));
        if (c.ops?.canCancel) b.push(btn('cancel', '✖', 'Отменить', ' dl-danger'));
        else if (c.cancel && !st.cxOpen) b.push(btn('cancel_group', '✖', 'Отменить', ' dl-danger'));
      } else if (c.kind === 'service' && c.state === 'active') {
        if (may('service')) b.push(btn('ready', '✅', 'Готово — из ремонта', ' btn--primary'));
        if (may('expense')) b.push(btn('expense', '🧾', 'Расход на ремонт'));
      }
      // Даты брони в Автопрокате другие — что верно: «Автопрокат» (форма правки с его датами) или «портал»
      if (c.wsDates && !c.wsDates.checked && st.canFix && !st.edit) {
        if (c.edit) b.push(btn('ws_dates_ws', '📅', 'Верно: Автопрокат'));
        b.push(btn('ws_dates_portal', '✔', 'Верно: портал'));
      }
      if (c.edit && st.canFix && !st.edit) b.push(btn('edit', '✏️', 'Даты и клиент'));
      return b.length ? `<div class="dl-acts">${b.join('')}</div>` : '';
    }

    /** Кнопка карточки: окно карточки закрываем — дальше своя форма (после неё «Парк» и карточки обновятся) */
    function doAct(a) {
      const c = st.card;
      if (!c) return;
      if (a === 'edit') { st.edit = true; st.prefill = null; st.msg = null; paint(); return; }
      if (a === 'ws_dates_ws') {
        const w = c.wsDates;
        st.edit = true;
        st.prefill = { from: w.from, to: w.to || w.seen, open: !w.to };
        st.msg = null;
        paint();
        return;
      }
      if (a === 'ws_dates_portal') { bookingOk(c); return; }
      if (a === 'cancel_group') { st.cxOpen = true; st.cxReason = ''; st.cxRefund = ''; st.cxBack = ''; st.msg = null; paint(); return; }
      const vehicleId = c.vehicleId;
      const forOp = { vehicleId, contractId: c.contract?.id || 0 };
      close();
      forget();
      if (['return', 'extend', 'swap', 'deposit_refund'].includes(a)) ctx.openOp(a, forOp);
      else if (a === 'extend_ws') ctx.openOp('extend', { ...forOp, form: { newTo: c.wsExtended?.until } });
      else if (a === 'income') ctx.openOp('income', { ...forOp, form: { income: { category: 'rent' } } });
      else if (a === 'ready') ctx.openOp('service', { vehicleId, form: { action: 'from_repair' } });
      else if (a === 'expense') ctx.openOp('expense', { vehicleId, form: { expense: { category: 'repair' } } });
      else if (a === 'issue') {
        ctx.newContract({ vehicleId, from: c.from ? `${c.from}T12:00` : undefined, to: c.to ? `${c.to}T12:00` : undefined,
          ...(c.opId ? { bookingOpId: c.opId } : {}), renter: { name: c.client?.name || '', phone: c.client?.phone || '' } });
      } else if (a === 'other' && c.ops) ctx.openOpsCard(c.ops.id, 'edit');
      else if (a === 'cancel' && c.ops) ctx.openOpsCard(c.ops.id, 'cancel');
    }

    function cardHtml(c) {
      const client = c.client ? [c.client.name, c.client.phone].filter(Boolean).join(' · ') : '';
      const crm = c.crmId && ctx.canCrm() ? ` <button type="button" class="link" data-dl-client="${c.crmId}">${esc(tr('карточка клиента'))} ›</button>` : '';
      const vehicles = c.vehicles.map((v) => `<button type="button" class="link" data-dl-vehicle="${esc(v.plate)}">${esc(v.plate)}</button>${c.vehicles.length > 1 && v.from && v.to ? ` <span class="muted">(${esc(`${fmtDm.format(dateOf(v.from))}–${fmtDm.format(lastDay(v.to))}`)})</span>` : ''}`).join(' → ');
      const rows = [
        [tr('Клиент'), client ? `${esc(client)}${crm}` : `<span class="muted">—</span>`],
        [tr('Техника'), `${esc(c.model)} · ${vehicles}`],
        [tr('Даты'), esc(`${datesText(c)}${c.kind === 'rent' ? ` · ${tr('{n} дн.', { n: daysOf(c) })}` : ''}`)],
        ...pastRows(c),
        ...extrasRows(c),
        c.kind === 'service' && c.what ? [tr('Что делали'), esc(c.what)] : null,
        repairCostRow(c),
        c.issuedTo ? [tr('Выдана'), `<button type="button" class="link" data-dl-open="${c.issuedTo.id}">${esc(titleOf(c.issuedTo))}</button>`] : null,
        c.swapFrom ? [tr('Замена: из'), `<button type="button" class="link" data-dl-open="${c.swapFrom.id}">${esc(titleOf(c.swapFrom))}</button> · ${esc(c.swapFrom.plate)}`] : null,
        c.swapTo ? [tr('Замена: на'), `<button type="button" class="link" data-dl-open="${c.swapTo.id}">${esc(titleOf(c.swapTo))}</button> · ${esc(c.swapTo.plate)}`] : null,
        agentRow(c),
        cancelRow(c)
      ].filter(Boolean);
      const probs = c.problems || [];
      return `<div class="sheet__body dl-card dl-card--${c.kind}">
        <div class="sheet__head">
          <div>${st.stack.length ? `<button type="button" class="link dl-back" data-dl-back>‹ ${esc(tr('Назад'))}</button> ` : ''}<div class="muted">${esc(c.model)} · ${esc(c.plate)}</div>
            <h2>${ICON[c.kind]} ${esc(titleOf(c))}</h2>
            <div class="dl-chips"><span class="pill dl-state dl-state--${c.kind} dl-state--${phaseOf(c)}">● ${esc(stateText(c))}</span>${c.overdueDays ? ` <span class="pill dl-state--bad">${esc(tr('{n} дн. просрочки', { n: c.overdueDays }))}</span>` : ''}</div></div>
          <button type="button" class="icon-btn icon-btn--plain" data-dl-close aria-label="×">×</button>
        </div>
        ${stepsOf(c)}
        ${actionsHtml(c)}
        <dl class="dl-dl">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>
        ${c.calc ? ctx.bookCalc(c.calc) : ''}
        ${agentBlock(c)}
        ${probs.length ? `<div class="dl-probs"><b>${esc(tr('Ошибки этой карточки'))}</b>${probs.map(problemHtml).join('')}</div>` : ''}
        ${swapsHtml(c)}
        ${moneyHtml(c)}
        ${reconHtml(c)}
        ${docsHtml(c)}
        ${cancelHtml(c)}
        ${st.msg && !st.delOpen && !st.cxOpen ? `<p class="vh-msg vh-msg--${st.msg.kind}" role="status">${esc(st.msg.text)}</p>` : ''}
        ${editHtml(c)}
        ${delHtml(c)}
        ${historyHtml(c)}
      </div>`;
    }

    /** Ремонт: затраты за дни ремонта и 3 дня после; «под вопросом» — расходы, у которых Аналитик ещё спрашивает машину */
    function repairCostRow(c) {
      const r = c.repairCost;
      if (!r) return null;
      const doubt = r.doubtThb ? tr('под вопросом {sum}', { sum: money(r.doubtThb) }) : '';
      const head = [r.thb ? money(r.thb) : doubt ? '' : tr(r.none ? 'без затрат' : 'пока нет'), doubt].filter(Boolean).join(' · ');
      const list = r.items.map((x) => `<li>${esc(money(x.thb))} · ${esc(`${x.day.slice(8, 10)}.${x.day.slice(5, 7)}`)}${x.text ? ` · ${esc(x.text)}` : ''}${x.src === 'group' ? ` · ${esc(tr('из рабочей группы'))}` : ''}</li>`).join('');
      return [tr('Затраты на ремонт'), `${esc(head)}${list ? `<details class="dl-pays"><summary>${esc(tr('Расходы: {n}', { n: r.items.length }))}</summary><ol class="vh-paylist">${list}</ol></details>` : ''}`];
    }

    /** Отменённая бронь: причина и кто отменил */
    function cancelRow(c) {
      if (c.kind !== 'booking' || c.state !== 'cancelled') return null;
      const h = [...(c.history || [])].reverse().find((x) => x.kind === 'cancelled');
      if (!h) return null;
      const why = [h.code && CX_REASON[h.code] ? tr(CX_REASON[h.code]) : '', h.note].filter(Boolean).join(' — ');
      return [tr('Причина отмены'), esc([why || '—', h.by].filter(Boolean).join(' · '))];
    }

    /** «✖ Отменить бронь» (бронь из отчёта группы): причина обязательна. Бронь остаётся в истории зачёркнутой */
    function cancelHtml(c) {
      if (!st.cxOpen || !c.cancel) return '';
      const chips = c.cancel.reasons.map((r) => `<label class="chip dl-cx__chip"><input type="radio" name="reason" value="${r}"${st.cxReason === r ? ' checked' : ''} required> ${esc(tr(CX_REASON[r] || r))}</label>`).join('');
      const gone = `<div class="dl-cx__hint" data-dl-cxhint${st.cxReason === 'gone' ? '' : ' hidden'}>⚠ ${esc(tr('Клиенту поставим отметку «Только по предоплате» и запишем в его карточку: какая бронь, машина и даты. Следующая бронь — только с предоплатой.'))}</div>`;
      return `<form class="dl-form dl-cx" data-dl-cx novalidate>
        <b>✖ ${esc(tr('Отменить «{no}»?', { no: titleOf(c) }))}</b>
        <div class="jr-small">${esc(tr('Бронь не удаляется: останется в истории машины зачёркнутой. Машина станет свободной на эти дни.'))}</div>
        <div class="dl-cx__reasons" role="radiogroup" aria-label="${esc(tr('Причина'))}">${chips}</div>
        ${gone}
        ${c.cancel.prepaid > 0 ? prepaidHtml(c.cancel.prepaid) : ''}
        <label class="field"><span data-dl-cxlabel>${esc(tr(st.cxReason === 'other' ? 'Комментарий *' : 'Комментарий (необязательно)'))}</span>
          <textarea class="search" name="comment" rows="2" maxlength="300"></textarea></label>
        <div class="muted jr-small">${esc(tr('В рабочую группу уйдёт сообщение об отмене.'))}</div>
        ${st.msg ? `<p class="vh-msg vh-msg--${st.msg.kind}" role="status">${esc(st.msg.text)}</p>` : ''}
        <div class="vh-actions"><button type="submit" class="btn btn--small dl-danger"${st.saving ? ' disabled' : ''}>✖ ${esc(tr('Отменить бронь'))}</button>
          <button type="button" class="btn btn--small" data-dl-cxclose>${esc(tr('Назад'))}</button></div>
      </form>`;
    }
    /** Предоплата отменённой брони: осталась (так по правилам), вернули, вернули часть. Осталась — войдёт в выручку сама */
    const CX_REFUND = { kept: 'Осталась у нас', returned: 'Вернули клиенту', partial: 'Вернули часть' };
    function prepaidHtml(sum) {
      const mode = st.cxRefund || 'kept';
      return `<fieldset class="ops-refund"><legend>${esc(tr('Предоплата {sum} — что с ней?', { sum: money(sum) }))}</legend>
        ${Object.entries(CX_REFUND).map(([k, label]) => `<label class="mk-check"><input type="radio" name="refund" value="${k}"${mode === k ? ' checked' : ''}> ${esc(tr(label))}</label>`).join('')}
        <label class="field" data-dl-cxback${mode === 'partial' ? '' : ' hidden'}><span>${esc(tr('Сколько вернули, ฿'))}</span><input class="search" name="refundSum" inputmode="numeric" value="${esc(st.cxBack || '')}"></label>
      </fieldset>`;
    }
    async function cancelCard(form) {
      const c = st.card;
      const f = new FormData(form);
      const reason = String(f.get('reason') || '');
      const comment = String(f.get('comment') || '').trim();
      st.cxReason = reason;
      st.cxRefund = String(f.get('refund') || '');
      st.cxBack = String(f.get('refundSum') || '').trim();
      const back = Number(st.cxBack.replace(/[\s,]/g, ''));
      if (!reason) { st.msg = { kind: 'error', text: tr('Выберите причину отмены.') }; paint(); return; }
      if (reason === 'other' && comment.length < 3) { st.msg = { kind: 'error', text: tr('Напишите, почему отменили.') }; paint(); return; }
      if (st.cxRefund === 'partial' && !(back > 0 && back < c.cancel.prepaid)) { st.msg = { kind: 'error', text: tr('Укажите, сколько вернули (меньше предоплаты).') }; paint(); return; }
      st.saving = true;
      st.msg = null;
      paint();
      try {
        const r = await api('/deal/cancel', { body: { id: c.id, reason, comment, ...(st.cxRefund ? { refund: { mode: st.cxRefund, amount: back || null } } : {}) } });
        st.saving = false;
        st.cxOpen = false;
        forget();
        await ctx.reloadFleet?.();
        const wa = tr({ sent: 'Сообщение об отмене ушло в рабочую группу.', queued: 'Бот WhatsApp не на связи — сообщение уйдёт в рабочую группу, когда он подключится.', off: 'Рабочая группа не настроена — сообщение не ушло.' }[r.wa] || 'Сообщение в рабочую группу не ушло: бот не ответил.');
        const who = r.client?.crmId
          ? `<p>⚠ ${esc(tr('Клиенту поставлена отметка «Только по предоплате». Пропадал раз: {n}.', { n: r.client.times || 1 }))}${ctx.canCrm() ? ` <button type="button" class="link" data-dl-client="${r.client.crmId}">${esc(tr('карточка клиента'))} ›</button>` : ''}</p>` : '';
        const dlg = dialogEl();
        dlg.innerHTML = `<div class="sheet__body"><div class="sheet__head"><h2>✖ ${esc(tr('Бронь отменена: {no}', { no: r.no || titleOf(c) }))}</h2>
          <button type="button" class="icon-btn icon-btn--plain" data-dl-close aria-label="×">×</button></div>
          ${who}<p class="muted">${esc(wa)}</p>
          <div class="vh-actions"><button type="button" class="btn btn--small" data-dl-open="${c.id}">${esc(tr('Открыть карточку'))}</button>
            <button type="button" class="btn btn--small" data-dl-close>${esc(tr('Закрыть'))}</button></div></div>`;
      } catch (err) {
        st.saving = false;
        const text = { reason_required: 'Выберите причину отмены.', comment_required: 'Напишите, почему отменили.', bad_refund_amount: 'Укажите, сколько вернули (меньше предоплаты).', already_cancelled: 'Эта бронь уже отменена.',
          booking_closed: 'Бронь уже выдана — отменять нечего.', use_ops_cancel: 'Эту бронь отмените через «Операции».', read_only: 'Отменять брони могут менеджер, владелец и админ.', not_found: 'Карточка уже изменилась — откройте её заново.' }[err.code];
        st.msg = { kind: 'error', text: tr(text || 'Не отменилось: {e}', { e: err.code || err.message }) };
        paint();
      }
    }

    /** Удалить статус (только админ): запись по ошибке — с причиной. Деньги и документы не трогаем */
    const DEL_WHAT = {
      rent: 'Аренда пропадёт из карточки техники и календаря. Деньги, договор и акты не меняются — их правят отдельно.',
      booking: 'Бронь пропадёт из календаря, техника станет свободной на эти дни для сайта и ботов. Предоплаты не меняются.',
      service: 'Ремонт снимется: техника станет «Свободна», автозадачи механику по этому ремонту закроются.'
    };
    function delHtml(c) {
      if (!c.del) return '';
      if (c.del.block === 'op_booking') return `<div class="dl-block muted jr-small">🗑 ${esc(tr('Эту бронь внесли через «＋ Операция»: удалите её кнопкой «✖ Отменить» — там же решите, что делать с предоплатой.'))}</div>`;
      if (c.del.block) return '';
      if (!st.delOpen) return `<div class="dl-block"><div class="dl-acts"><button type="button" class="btn btn--small dl-danger" data-dl-delopen>🗑 ${esc(tr('Удалить'))}</button></div>
        <div class="muted jr-small">${esc(tr('Только для записей по ошибке. Видит только админ.'))}</div></div>`;
      return `<form class="dl-form" data-dl-del novalidate>
        <b>🗑 ${esc(tr('Удалить «{no}»?', { no: titleOf(c) }))}</b>
        <div class="jr-small">${esc(tr(DEL_WHAT[c.kind] || DEL_WHAT.rent))}</div>
        <label class="field"><span>${esc(tr('Причина удаления'))} *</span><textarea class="search" name="reason" rows="2" maxlength="300" required></textarea></label>
        <div class="muted jr-small">${esc(tr('В рабочую группу уйдёт сообщение об удалении. Запись останется в журнале и в списке «Удалённые».'))}</div>
        ${st.msg ? `<p class="vh-msg vh-msg--${st.msg.kind}" role="status">${esc(st.msg.text)}</p>` : ''}
        <div class="vh-actions"><button type="submit" class="btn btn--small dl-danger"${st.saving ? ' disabled' : ''}>🗑 ${esc(tr('Удалить'))}</button>
          <button type="button" class="btn btn--small" data-dl-delclose>${esc(tr('Отмена'))}</button></div>
      </form>`;
    }
    async function deleteCard(reason) {
      const c = st.card;
      if (String(reason || '').trim().length < 3) {
        st.msg = { kind: 'error', text: tr('Напишите причину удаления.') };
        paint();
        return;
      }
      st.saving = true;
      st.msg = null;
      paint();
      try {
        const r = await api('/deal/delete', { body: { id: c.id, reason: String(reason).trim() } });
        st.saving = false;
        st.delOpen = false;
        forget();
        await ctx.reloadFleet?.();
        const dlg = dialogEl();
        dlg.innerHTML = `<div class="sheet__body"><div class="sheet__head"><h2>🗑 ${esc(tr('Удалено: {no}', { no: r.no || titleOf(c) }))}</h2>
          <button type="button" class="icon-btn icon-btn--plain" data-dl-close aria-label="×">×</button></div>
          <p class="muted">${esc(tr({ sent: 'Сообщение об удалении ушло в рабочую группу.', queued: 'Бот WhatsApp не на связи — сообщение уйдёт в рабочую группу, когда он подключится.', off: 'Рабочая группа не настроена — сообщение не ушло.' }[r.wa] || 'Сообщение в рабочую группу не ушло: бот не ответил.'))}</p>
          <div class="vh-actions"><button type="button" class="btn btn--small" data-dl-close>${esc(tr('Закрыть'))}</button></div></div>`;
      } catch (err) {
        st.saving = false;
        const text = { reason_required: 'Напишите причину удаления.', admin_only: 'Удалять может только админ.', op_booking: 'Эту бронь удалите кнопкой «✖ Отменить».', not_found: 'Карточка уже удалена или изменилась.' }[err.code];
        st.msg = { kind: 'error', text: tr(text || 'Не удалилось: {e}', { e: err.code || err.message }) };
        paint();
      }
    }

    /** Прошлая аренда (внесена задним числом): цена или «бесплатно», причина, кто и когда внёс */
    function pastRows(c) {
      const p = c.past;
      if (!p) return [];
      return [
        [tr('Цена'), p.price ? esc(money(p.price)) : p.unknown ? esc(tr('не указана — считаем по прайсу')) : `🎁 ${esc(tr('бесплатно'))}`],
        p.reason ? [tr('Причина'), esc(p.reason)] : null,
        p.note ? [tr('Заметка'), esc(p.note)] : null,
        [tr('Внесена задним числом'), esc([p.by, ctx.dateTime(p.at)].filter(Boolean).join(' · '))]
      ].filter(Boolean);
    }

    /** «＋ Прошлая аренда»: окно с формой — даты, кто брал, цена (0 — бесплатно, тогда причина), заметка */
    const PAST_REASONS = ['Тест для сотрудника', 'Для своих', 'Партнёр', 'Была до портала'];
    function openPast(vehicleId) {
      const data = st.byVeh.get(vehicleId)?.data;
      st.card = null;
      st.past = { vehicleId, plate: data?.plate || '', saving: false, msg: null, values: {} };
      const dlg = dialogEl();
      paintPast();
      if (!dlg.open) dlg.showModal();
      dlg.querySelector('[data-dl-past] input[name="from"]')?.focus();
    }
    function paintPast() {
      const p = st.past;
      if (!p) return;
      const v = p.values;
      const today = ctx.todayIso ? ctx.todayIso() : new Date(Date.now() + BKK).toISOString().slice(0, 10);
      const chips = PAST_REASONS.map((r) => `<button type="button" class="chip" data-dl-pastreason="${esc(tr(r))}">${esc(tr(r))}</button>`).join('');
      dialogEl().innerHTML = `<div class="sheet__body"><div class="sheet__head"><h2>＋ ${esc(tr('Прошлая аренда'))}</h2>
          <button type="button" class="icon-btn icon-btn--plain" data-dl-close aria-label="×">×</button></div>
        <p class="muted jr-small">${esc(tr('Аренда, которой нет в портале: была раньше, тест, для своих. Появится в календаре техники, в карточках и в сверке аренд. Текущий статус техники не меняется.'))}${p.plate ? ` · <b>${esc(p.plate)}</b>` : ''}</p>
        <form class="dl-form" data-dl-past novalidate>
          <div class="dl-form__row">
            <label class="field"><span>${esc(tr('Выдана'))}</span><input class="search" type="date" name="from" max="${today}" value="${esc(v.from || '')}" required></label>
            <label class="field"><span>${esc(tr('Вернули'))}</span><input class="search" type="date" name="to" max="${today}" value="${esc(v.to || '')}" required></label>
          </div>
          <div class="dl-form__row">
            <label class="field"><span>${esc(tr('Кто брал'))}</span><input class="search" name="clientName" value="${esc(v.clientName || '')}" autocomplete="off"></label>
            <label class="field"><span>${esc(tr('Телефон'))}</span><input class="search" name="clientPhone" value="${esc(v.clientPhone || '')}" inputmode="tel" autocomplete="off"></label>
          </div>
          <div class="dl-form__row">
            <label class="field"><span>${esc(tr('Цена за всю аренду, ฿ (0 — бесплатно)'))}</span><input class="search" name="price" inputmode="numeric" value="${esc(v.price ?? '')}" required></label>
          </div>
          <label class="field"><span>${esc(tr('Причина (для бесплатной — обязательно)'))}</span><input class="search" name="reason" value="${esc(v.reason || '')}" maxlength="200" autocomplete="off"></label>
          <div class="dl-chips">${chips}</div>
          <label class="field"><span>${esc(tr('Заметка'))}</span><input class="search" name="note" value="${esc(v.note || '')}" maxlength="300" autocomplete="off"></label>
          ${p.msg ? `<p class="${p.msg.kind === 'error' ? 'warn' : 'muted'}">${esc(p.msg.text)}</p>` : ''}
          <div class="vh-actions"><button type="submit" class="btn btn--small btn--primary"${p.saving ? ' disabled' : ''}>${esc(tr('Сохранить'))}</button>
            <button type="button" class="btn btn--small" data-dl-close>${esc(tr('Отмена'))}</button></div>
        </form></div>`;
    }
    const PAST_ERR = {
      date_required: 'Укажите обе даты.', date_order: 'Дата возврата раньше даты выдачи.', past_future: 'Прошлая аренда — только даты до сегодня включительно.',
      price_required: 'Укажите цену целым числом (0 — бесплатно).', reason_required: 'Для бесплатной аренды напишите причину.',
      past_overlap: 'На эти дни у техники уже есть аренда: {d}.', read_only: 'Нет прав вносить аренду.', not_found: 'Техника не найдена.'
    };
    async function savePast(form) {
      const p = st.past;
      if (!p || p.saving) return;
      const f = new FormData(form);
      p.values = Object.fromEntries(['from', 'to', 'clientName', 'clientPhone', 'price', 'reason', 'note'].map((k) => [k, String(f.get(k) || '').trim()]));
      const v = p.values;
      const local = !v.from || !v.to ? 'date_required' : v.to < v.from ? 'date_order' : !/^\d{1,7}$/.test(v.price.replace(/[\s,]/g, '')) ? 'price_required'
        : Number(v.price.replace(/[\s,]/g, '')) === 0 && !v.reason ? 'reason_required' : null;
      if (local) { p.msg = { kind: 'error', text: tr(PAST_ERR[local]) }; paintPast(); return; }
      p.saving = true;
      p.msg = null;
      paintPast();
      try {
        await api('/fleet/past-rent', { body: { vehicleId: p.vehicleId, ...v } });
        st.past = null;
        close();
        forget();
        await ctx.reloadFleet?.();
        await load(p.vehicleId);
      } catch (err) {
        p.saving = false;
        p.msg = { kind: 'error', text: PAST_ERR[err.code] ? tr(PAST_ERR[err.code], { d: err.data?.detail || '' }) : tr('Не сохранилось: {e}', { e: err.code || err.message }) };
        paintPast();
      }
    }

    /** «Верно: портал» по датам брони — даты в Автопрокате исправят там */
    async function bookingOk(c) {
      st.saving = true;
      paint();
      try {
        await api('/fleet/booking-check', { body: { vehicleId: c.vehicleId, sig: c.wsDates.sig } });
        st.saving = false;
        st.msg = { kind: 'ok', text: tr('Отмечено: верно в портале. Даты брони в Автопрокате исправьте там.') };
        await refresh();
      } catch (err) {
        st.saving = false;
        st.msg = { kind: 'error', text: tr('Не сохранилось: {e}', { e: err.code || err.message }) };
        paint();
      }
    }

    async function saveEdit(form) {
      const e = st.card.edit;
      const f = new FormData(form);
      const body = { src: e.src, ref: e.ref, kind: e.kind, vehicleId: e.vehicleId, from: f.get('from') || undefined, to: f.get('to') || undefined,
        returned: f.get('returned') === 'on', clientName: f.get('clientName') || '', clientPhone: f.get('clientPhone') || '' };
      st.saving = true;
      paint();
      try {
        await api('/fleet/plan/edit', { body });
        st.saving = false;
        st.edit = false;
        st.prefill = null;
        st.msg = { kind: 'ok', text: tr('Сохранено') };
        await refresh();
      } catch (err) {
        st.saving = false;
        st.msg = { kind: 'error', text: tr('Не сохранилось: {e}', { e: err.code || err.message }) };
        paint();
      }
    }

    /** Карточка и «Парк» после изменений */
    async function refresh(id = st.card?.id) {
      forget();
      await ctx.reloadFleet?.();
      try {
        const data = await api(`/deal?id=${id}`);
        st.card = data.card;
      } catch { /* карточку убрали — остаётся прежний вид */ }
      paint();
    }

    async function setSwap(id, mode) {
      try {
        const r = await api('/deal/swap', { body: { id, mode } });
        st.msg = { kind: 'ok', text: tr(mode === 'new' ? 'Теперь это новая аренда.' : 'Теперь это та же аренда.') };
        await refresh(st.card.vehicles.length > 1 || mode === 'continue' ? r.id || st.card.id : st.card.id);
      } catch (err) {
        st.msg = { kind: 'error', text: tr('Не сохранилось: {e}', { e: err.code || err.message }) };
        paint();
      }
    }

    function close() { const dlg = document.getElementById('dl-dialog'); if (dlg?.open) dlg.close(); }

    /* ---------------------------------------------------- Поиск в «Парке» */

    /** Номер карточки в строке поиска «Парка» — сама карточка над списком */
    const NO_RE = /^\s*[АAБBСCRS]\s*[-–№#]?\s*\d{1,7}\s*$/i;
    function searchHits(q) {
      const text = String(q || '').trim();
      if (!NO_RE.test(text)) { st.hits = null; st.hitsFor = ''; return ''; }
      if (st.hitsFor !== text) {
        st.hitsFor = text;
        st.hits = null;
        api(`/deals/find?q=${encodeURIComponent(text)}`).then((r) => {
          if (st.hitsFor !== text) return;
          st.hits = r.items || [];
          const box = document.querySelector('[data-dl-hits]');
          if (box) box.innerHTML = hitsInner();
        }).catch(() => { st.hits = []; });
      }
      return `<div class="dl-hits" data-dl-hits>${hitsInner()}</div>`;
    }
    const hitsInner = () => (st.hits === null ? `<div class="muted jr-small">${esc(tr('Ищу карточку…'))}</div>`
      : st.hits.length ? `<div class="dl-list">${st.hits.map((c) => rowHtml(c, { withPlate: true })).join('')}</div>`
        : `<div class="muted jr-small">${esc(tr('Карточка с таким номером не найдена'))}</div>`);

    /* -------------------------------------------------------------- Клики */

    function onClick(event) {
      const t = event.target;
      const el = t.closest('[data-dl-open], [data-dl-view], [data-dl-more], [data-dl-close], [data-dl-back], [data-dl-edit], [data-dl-editclose], [data-dl-swap], [data-dl-doc], [data-dl-client], [data-dl-vehicle], [data-dl-act], [data-dl-plan], [data-dl-freeopen], [data-dl-freeclose], [data-dl-freeapprove], [data-dl-freeremove], [data-dl-delopen], [data-dl-delclose], [data-dl-agopen], [data-dl-agclose], [data-dl-agent], [data-dl-pastopen], [data-dl-pastreason], [data-dl-cxclose]');
      if (!el) return false;
      const ds = el.dataset;
      const inDialog = Boolean(el.closest('#dl-dialog'));
      if (ds.dlOpen) { open(Number(ds.dlOpen), { push: inDialog }); return true; }
      if (ds.dlView) {
        st.view = ds.dlView === 'list' ? 'list' : 'line';
        try { localStorage.setItem(VIEW_KEY, st.view); } catch { /* хранилище недоступно */ }
        repaintSections();
        return true;
      }
      if (ds.dlMore) {
        const id = Number(ds.dlMore);
        if (st.more.has(id)) st.more.delete(id); else st.more.add(id);
        repaintSections();
        return true;
      }
      if ('dlClose' in ds) { close(); return true; }
      if ('dlBack' in ds) { const id = st.stack.pop(); if (id) { open(id, { push: false }).then(() => {}); } return true; }
      if ('dlEdit' in ds) { st.edit = true; st.prefill = null; st.msg = null; paint(); return true; }
      if ('dlEditclose' in ds) { st.edit = false; st.prefill = null; paint(); return true; }
      if (ds.dlSwap) { const [id, mode] = ds.dlSwap.split(':'); setSwap(Number(id), mode); return true; }
      if (ds.dlDoc) { close(); ctx.openContract(Number(ds.dlDoc)); return true; }
      if (ds.dlClient) { close(); ctx.openClient(Number(ds.dlClient)); return true; }
      if (ds.dlVehicle) { close(); ctx.openVehicle(ds.dlVehicle); return true; }
      if (ds.dlAct) { doAct(ds.dlAct); return true; }
      if ('dlFreeopen' in ds) { st.freeOpen = true; paint(); return true; }
      if ('dlFreeclose' in ds) { st.freeOpen = false; paint(); return true; }
      if ('dlAgopen' in ds) { st.agOpen = true; st.msg = null; paint(); return true; }
      if ('dlAgclose' in ds) { st.agOpen = false; paint(); return true; }
      if (ds.dlAgent) { agentAct(ds.dlAgent); return true; }
      if ('dlDelopen' in ds) { st.delOpen = true; st.msg = null; paint(); dialogEl().querySelector('[data-dl-del] textarea')?.focus(); return true; }
      if ('dlDelclose' in ds) { st.delOpen = false; paint(); return true; }
      if ('dlCxclose' in ds) { st.cxOpen = false; st.msg = null; paint(); return true; }
      if (ds.dlPastopen) { openPast(Number(ds.dlPastopen)); return true; }
      if (ds.dlPastreason) { const input = el.closest('form')?.querySelector('input[name="reason"]'); if (input) { input.value = ds.dlPastreason; input.focus(); } return true; }
      if ('dlFreeapprove' in ds) { freeAct('/rent-free/approve', {}); return true; }
      if ('dlFreeremove' in ds) { if (window.confirm(tr('Снять отметку «Бесплатно» с этой аренды?'))) freeAct('/rent-free/remove', {}); return true; }
      // ТО по плану: форма «Сервис» с этой техникой
      if (ds.dlPlan) { forget(); ctx.openOp('service', { vehicleId: Number(ds.dlPlan), form: { action: 'maintenance' } }); return true; }
      return false;
    }

    function repaintSections() {
      for (const box of document.querySelectorAll('[data-dl-veh]')) {
        const have = st.byVeh.get(Number(box.dataset.dlVeh));
        if (have) box.innerHTML = sectionInner(have.data);
        afterRenderLines(Number(box.dataset.dlVeh));
      }
    }

    document.addEventListener('submit', (event) => {
      const free = event.target.closest?.('[data-dl-free]');
      if (free) {
        event.preventDefault();
        const f = new FormData(free);
        freeAct('/rent-free', { reason: f.get('reason'), comment: f.get('comment') || '' });
        return;
      }
      const past = event.target.closest?.('[data-dl-past]');
      if (past) {
        event.preventDefault();
        savePast(past);
        return;
      }
      const cx = event.target.closest?.('[data-dl-cx]');
      if (cx) {
        event.preventDefault();
        cancelCard(cx);
        return;
      }
      const del = event.target.closest?.('[data-dl-del]');
      if (del) {
        event.preventDefault();
        deleteCard(new FormData(del).get('reason'));
        return;
      }
      const form = event.target.closest?.('[data-dl-form]');
      if (!form) return;
      event.preventDefault();
      saveEdit(form);
    });
    // Отмена брони: причина выбрана — подсказка про метку клиента и «комментарий обязателен» для «Другое»
    document.addEventListener('change', (event) => {
      const refund = event.target.closest?.('[data-dl-cx] input[name="refund"]');
      if (refund) {
        st.cxRefund = refund.value;
        refund.closest('form').querySelector('[data-dl-cxback]').hidden = refund.value !== 'partial';
        return;
      }
      const r = event.target.closest?.('[data-dl-cx] input[name="reason"]');
      if (!r) return;
      st.cxReason = r.value;
      const form = r.closest('form');
      const hint = form.querySelector('[data-dl-cxhint]');
      if (hint) hint.hidden = r.value !== 'gone';
      const label = form.querySelector('[data-dl-cxlabel]');
      if (label) label.textContent = tr(r.value === 'other' ? 'Комментарий *' : 'Комментарий (необязательно)');
    });
    // Строка-карточка — с клавиатуры тоже
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      const row = event.target.closest?.('.dl-row[data-dl-open]');
      if (row) { event.preventDefault(); open(Number(row.dataset.dlOpen)); }
    });
    // Ширина экрана изменилась (поворот, окно) — лента или список
    let resizeTimer = null;
    window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(repaintSections, 150); });

    return { section, afterRender, onClick, open, openAt, act, cancel, clientBlock, searchHits, forget, noOf };
  }

  window.STAFF_DEALS = { create };
})();
