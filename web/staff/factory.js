/*
 * «🏭 Завод» — весь бизнес одной схемой (сервер — server/src/factory.js). Видят владелец и админ,
 * уменьшенный завод сразу виден в «Обзоре» (preview), весь экран — кнопкой «Подробнее» (адрес — #factory).
 * Два вида: «Завод» — цеха, баки парка, труба денег и сейф; «Потоки» — толщина линии = сколько людей или денег.
 * Телефон и узкое окно — тот же конвейер сверху вниз. Нажали на блок — окно с причинами и списком, что исправить.
 * Тексты — trRu (словари tr.<язык>.js), цвета — переменные .fa в staff.css (светлая и тёмная тема).
 */
(function () {
  'use strict';

  const VIEW_KEY = 'jr_fa_view';
  const CHANNEL = { whatsapp: 'WhatsApp', telegram: 'Telegram', site: 'Форма сайта', agent: 'Агенты', other: 'Другое' };
  const REASON = { changed_mind: 'Передумал', dates: 'Даты прошли', no_answer: 'Не ответил', no_show: 'Не приехал', no_vehicle: 'Нет техники', expensive: 'Дорого', archive: 'В архиве без причины', other: 'Другое' };
  const SHOP = { service: 'Сервис и ремонт', logistics: 'Логистика', staff: 'Персонал', office: 'Офис и налоги', partners: 'Партнёрам', other: 'Прочее' };
  const SHOP_ORDER = ['other', 'office', 'staff', 'logistics', 'partners', 'service'];
  const ITEM = {
    repair: 'ремонт', wash: 'мойка', fuel: 'топливо', delivery: 'такси и доставка', salary: 'оклады', overtime: 'переработки', office: 'офис', tax: 'налоги',
    insurance: 'страховки', it: 'сервисы и связь', ads: 'реклама', investors: 'инвесторам', owners: 'владельцам', agents: 'агентам', other: 'без статьи', refunds: 'возвраты'
  };
  const ASK = {
    inventory: ['Расхождения последней инвентаризации', 'inventory'], doubt: ['Деньги под вопросом', 'unc'], odd: ['Находки ночной проверки: деньги', 'learn'],
    odd_rents: ['Находки ночной проверки: аренды', 'learn'], jobs_old: ['Задачи сервиса старше 14 дней', 'service'], no_category: ['Расходы без статьи', 'finance'],
    q_link: ['Вопросы Аналитика: чья это заявка', 'wait'], q_merge: ['Вопросы Аналитика: повторные записи', 'wait'], q_status: ['Вопросы Аналитика: статусы техники', 'wait'],
    q_field: ['Вопросы Аналитика: данные в карточках', 'wait'], q_fleet: ['Вопросы Аналитика: парк', 'wait'], q_obs: ['Вопросы Аналитика: записи журнала', 'wait'], q_act: ['Вопросы Аналитика: что сделать', 'wait']
  };
  // Те же слова, что в «🎯 Неуверенность данных» (uncertainty.js)
  const DOUBT = {
    pay: 'Приход не привязан к аренде', expense: 'Расход не привязан к машине', money: 'Деньги закончившейся аренды не сходятся', cash: 'Деньги в сообщении группы, в портале записи нет',
    twin: 'Возможно, одни и те же деньги записаны дважды', invpay: 'Выплата инвестору — непонятно кому', obs_amount: 'Наблюдатель записал сумму не так',
    obs_where: 'Наблюдатель записал деньги не на ту машину или операцию', booking_days: 'Даты брони разные — сумма за лишние или недостающие дни'
  };
  // Какой блок подсветить: шаг, где застревает, — это вход в следующий блок
  const NECK_BLOCK = { gates: 'dialogs', dialogs: 'requests', requests: 'bookings', fleet: 'fleet', service: 'service' };
  const NARROW = 1100;

  function create(ctx) {
    const { api, esc } = ctx;
    const tr = (s, p) => window.trRu(s, p);
    const saved = (() => { try { return localStorage.getItem(VIEW_KEY); } catch { return null; } })();
    const st = { period: 'month', view: saved === 'flows' ? 'flows' : 'factory', data: null, key: null, at: 0, loading: false, failed: false, seq: 0, own: false, from: '', to: '', block: null };

    /* ------------------------------------------------------------ Помощники */

    const locale = () => window.STAFF_LOCALE || 'ru-RU';
    const num = (n) => new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 }).format(Math.round(n || 0)).replace('-', '−');
    const thb = (n) => `${num(n)} ฿`;
    const pct = (a, b) => (b > 0 ? `${Math.round((a / b) * 100)} %` : '—');
    /** 1 ошибка, 2 ошибки, 5 ошибок; в словарях других языков — «один» и «много» */
    const pl = (n, one, few, many) => {
      if (window.STAFF_LANG !== 'ru') return tr(n === 1 ? one : many);
      const rule = new Intl.PluralRules('ru').select(Math.abs(n));
      return rule === 'one' ? one : rule === 'few' ? few : many;
    };
    const dmy = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
    const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
    const monthName = (m) => cap(new Date(`${m}-15T12:00:00Z`).toLocaleDateString(locale(), { month: 'long', timeZone: 'UTC' }));
    const bkkToday = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    /** «Декабрь, 1–26», «Ноябрь», «20.12–26.12», «26.12» */
    const rangeName = (r) => {
      if (r.fromDay === r.toDay) return dmy(r.fromDay);
      const m = r.fromDay.slice(0, 7);
      if (r.fromDay.endsWith('-01') && r.toDay.startsWith(m)) {
        const last = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();
        return Number(r.toDay.slice(8)) === last ? monthName(m) : `${monthName(m)}, 1–${Number(r.toDay.slice(8))}`;
      }
      return `${dmy(r.fromDay)}–${dmy(r.toDay)}`;
    };
    /** Период внутри фразы: «за декабрь, 1–26» */
    const inText = (r) => (window.STAFF_LANG === 'ru' ? rangeName(r).toLowerCase() : rangeName(r));
    const typeName = (k) => ctx.t(`pr.type.${k}`);
    const lampOf = (k) => st.data.blocks[k]?.lamp || 'ok';
    const narrow = () => window.matchMedia(`(max-width: ${NARROW - 0.02}px)`).matches;
    const reqs = () => st.data.requests;
    const outSum = () => st.data.money.expenses + st.data.money.investors;

    async function load(force = false) {
      const period = st.period;
      if (!force && st.data && st.key === period && Date.now() - st.at < 60000) { ctx.rerender(); return; }
      const seq = ++st.seq;
      st.loading = true;
      ctx.rerender();
      try {
        const data = await api(`/factory?period=${encodeURIComponent(period)}&lang=${encodeURIComponent(window.STAFF_LANG || 'ru')}`);
        if (seq !== st.seq) return;
        st.data = data;
        st.key = period;
        st.at = Date.now();
        st.failed = false;
      } catch {
        if (seq !== st.seq) return;
        st.failed = true;
      }
      st.loading = false;
      ctx.rerender();
      if (st.block && dlgEl()?.open) paintDialog();
    }

    /* ------------------------------------------------------------ Экран */

    /** Подпись длиннее своего места (другой язык, большое число) — уменьшить шрифт, чтобы не вылезала за цех */
    function fit() {
      for (const el of document.querySelectorAll('.fa-svg text[data-m]')) {
        const len = el.getComputedTextLength();
        if (len > Number(el.dataset.m)) el.setAttribute('font-size', (Number(el.getAttribute('font-size')) * Number(el.dataset.m) / len).toFixed(1));
      }
    }
    function render() {
      requestAnimationFrame(fit);
      return `<div class="fa${st.loading ? ' is-loading' : ''}" aria-busy="${st.loading}">${head()}${body()}</div>`;
    }

    function head() {
      const today = bkkToday();
      const thisM = today.slice(0, 7);
      const prevM = new Date(Date.parse(`${thisM}-01T00:00:00Z`) - 86400000).toISOString().slice(0, 7);
      const day = Number(today.slice(8));
      const items = [['today', tr('Сегодня')], ['week', tr('Неделя')], ['month', narrow() || day === 1 ? monthName(thisM) : `${monthName(thisM)}, 1–${day}`], ['prev', monthName(prevM)], ['own', tr(narrow() ? 'Даты' : 'Свои даты')]];
      const active = st.own || st.period.startsWith('r:') ? 'own' : st.period;
      const seg = (attr, list, on) => list.map(([id, name]) => `<button type="button" ${attr}="${id}" aria-pressed="${on === id}">${esc(name)}</button>`).join('');
      return `<div class="fa-top">
          <button type="button" class="fa-back" data-fa-back>‹ ${esc(ctx.t('tab.overview'))}</button>
          <h1>🏭 ${esc(tr('Завод'))}</h1>
          <div class="fa-seg" role="group" aria-label="${esc(tr('Период'))}">${seg('data-fa-period', items, active)}</div>
          <div class="fa-seg fa-seg--view" role="group" aria-label="${esc(tr('Вид'))}">${seg('data-fa-view', [['factory', tr('Завод')], ['flows', tr('Потоки')]], st.view)}</div>
        </div>
        ${active === 'own' ? `<form class="fa-own" data-fa-own>
          <label>${esc(tr('с'))} <input type="date" name="from" value="${esc(st.from || `${thisM}-01`)}" max="${today}" required></label>
          <label>${esc(tr('по'))} <input type="date" name="to" value="${esc(st.to || today)}" max="${today}" required></label>
          <button type="submit" class="btn btn--small">${esc(tr('Показать'))}</button></form>` : ''}`;
    }

    function body() {
      if (!st.data) return st.failed ? failedHtml() : `<div class="fa-wait"><span class="spinner" aria-hidden="true"></span> ${esc(tr('Собираю цифры…'))}</div>`;
      const small = narrow();
      const scene = st.view === 'flows' ? (small ? flowsPhone() : flowsScene()) : (small ? factoryPhone() : factoryScene());
      return `${st.failed ? failedHtml() : ''}${neckHtml()}${scene}
        <p class="fa-foot">${esc(tr('Парк, ошибки и касса — на сейчас, остальное — за {period}. Нажмите на блок, чтобы увидеть причины и список.', { period: inText(st.data.range) }))}</p>`;
    }
    const failedHtml = () => `<div class="fa-fail">${esc(tr('Не удалось загрузить цифры.'))} <button type="button" class="btn btn--small" data-fa-retry>${esc(tr('Повторить'))}</button></div>`;

    /* ------------------------------------------------------------ Узкое место */

    const NECK_NAME = { gates: 'сайт → диалог', dialogs: 'диалог → заявка', requests: 'заявка → бронь', service: 'ремонт' };
    function neckParts() {
      const d = st.data;
      const n = d.neck;
      const F = d.fleet;
      if (!n) {
        return { title: tr('Узкого места не видно'), quiet: true,
          text: d.few ? tr('За этот период мало диалогов и заявок, шаги не сравнить.') : tr('Каждый шаг не хуже своего ориентира.') };
      }
      const norm = Math.round(n.norm * 100);
      const p = Math.round(n.value * 100);
      const enough = F.free > F.total * 0.2 ? ` ${tr('Свободно {n} из {total}, значит техники хватает.', { n: F.free, total: F.total })}` : '';
      if (n.key === 'gates') return { title: tr(NECK_NAME.gates), text: tr('Из {a} посетителей написали {b}, это {p} %. Ориентир — {norm} %.', { a: num(d.gates.total), b: num(d.dialogs.total), p, norm }), btn: tr('Открыть «Маркетинг»'), go: 'marketing' };
      if (n.key === 'dialogs') return { title: tr(NECK_NAME.dialogs), text: tr('Из {a} новых диалогов заявку оставили {b}, это {p} %. Ориентир — {norm} %.', { a: num(d.dialogs.base), b: num(d.dialogs.withRequest), p, norm }) + enough, btn: tr('Открыть диалоги без заявки'), go: 'dialogs' };
      if (n.key === 'requests') {
        return { title: tr(NECK_NAME.requests), text: tr('Из {a} заявок с итогом до брони дошло {b}, это {p} %. Ориентир — {norm} %.', { a: n.settled, b: d.requests.reached, p, norm }) + enough,
          ...(d.requests.work ? { btn: tr('Заявки в работе: {n}', { n: d.requests.work }), block: 'requests' } : { btn: tr('Почему отказались'), block: 'bookings' }) };
      }
      if (n.key === 'fleet') {
        const x = F.types.find((y) => y.type === n.type);
        return { title: tr('парк, {type}', { type: typeName(n.type).toLowerCase() }), text: tr('Свободно {n} из {total}: сдавать почти нечего.', { n: x.free, total: x.total - x.service }), btn: tr('Открыть парк'), block: 'fleet' };
      }
      return { title: tr(NECK_NAME.service), text: tr('В ремонте {n} из {total}: больше десятой части парка не зарабатывает.', { n: F.service, total: F.total }), btn: tr('Открыть «Сервис»'), go: 'service' };
    }
    function neckHtml() {
      const n = neckParts();
      return `<div class="fa-neck${n.quiet ? ' is-quiet' : ''}"><b>${esc(n.quiet ? n.title : tr('Узкое место: {name}', { name: n.title }))}</b><p>${esc(n.text)}</p>
        ${n.btn ? `<button type="button" class="btn btn--primary btn--small" ${n.go ? `data-fa-go="${n.go}"` : `data-fa-block="${n.block}"`}>${esc(n.btn)}</button>` : ''}</div>`;
    }
    const neckOn = (block) => Boolean(st.data.neck) && NECK_BLOCK[st.data.neck.key] === block;

    /* ------------------------------------------------------------ Детали рисунка */

    const T = (x, y, s, o = {}) => `<text x="${x}" y="${y}" font-size="${o.s || 14}" font-weight="${o.w || 400}" text-anchor="${o.a || 'start'}"${o.m ? ` data-m="${o.m}"` : ''} style="fill:${o.c || 'var(--text)'}${o.ls ? `;letter-spacing:${o.ls}` : ''}">${esc(String(s))}</text>`;
    const R = (x, y, w, h, o = {}) => `<rect x="${x}" y="${y}" width="${Math.max(w, 0)}" height="${Math.max(h, 0)}" rx="${o.r ?? 8}" style="fill:${o.f || 'var(--surface)'};stroke:${o.st || 'none'};stroke-width:${o.sw || 0}${o.d ? `;stroke-dasharray:${o.d}` : ''}"${o.cls ? ` class="${o.cls}"` : ''}/>`;
    const P = (d, o = {}) => `<path d="${d}" style="fill:${o.f || 'none'};stroke:${o.st || 'none'};stroke-width:${o.sw || 0};stroke-linejoin:round${o.o ? `;fill-opacity:${o.o}` : ''}${o.d ? `;stroke-dasharray:${o.d}` : ''}"${o.cls ? ` class="${o.cls}"` : ''}/>`;
    const DEFS = `<defs><pattern id="fa-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" style="fill:var(--fa-res)"/><rect width="3" height="7" style="fill:var(--fa-cl)"/></pattern></defs>`;
    const LAMP_TEXT = { ok: 'ошибок нет', warn: 'есть замечания', err: 'есть ошибки' };
    /** Лампа цеха: сверху вниз красная, жёлтая, зелёная — горит одна (цвет и место, не только цвет) */
    const lamp = (x, y, state) => R(x - 2, y + 27, 4, 12, { r: 0, f: 'var(--fa-steel)' })
      + ['err', 'warn', 'ok'].map((k, i) => R(x - 7, y + i * 9, 14, 8, { r: 2, f: k === state ? `var(--fa-l-${k})` : 'var(--fa-l-off)' })).join('');
    const wide = (s) => String(s).length * 7.4;
    function badge(x, y, key, maxW = 300) {
      const text = badgeText(key);
      if (!text) return '';
      const err = lampOf(key) === 'err';
      const w = Math.min(wide(text) + 36, maxW);
      return R(x, y, w, 24, { r: 12, f: err ? 'var(--fa-er2)' : 'var(--fa-wa2)' }) + T(x + 10, y + 16.5, err ? '⚠' : '?', { s: 12.5, w: 800, c: err ? 'var(--fa-er)' : 'var(--fa-wa)' })
        + T(x + 26, y + 16.5, text, { s: 12.5, w: 700, c: err ? 'var(--fa-er)' : 'var(--fa-wa)' });
    }
    function badgeText(key) {
      const b = st.data.blocks[key];
      if (!b) return '';
      if (b.errors) return `${num(b.errors)} ${pl(b.errors, 'ошибка', 'ошибки', 'ошибок')}`;
      if (!b.warns) return '';
      return key === 'money' ? `${num(b.warns)} ${pl(b.warns, 'вопрос', 'вопроса', 'вопросов')}` : `${num(b.warns)} ${pl(b.warns, 'замечание', 'замечания', 'замечаний')}`;
    }
    /** Цех: корпус с пилообразной крышей */
    function shop(x, y, w, h, teeth = 3, f = 'var(--fa-shop)') {
      const t = w / teeth;
      let d = `M${x} ${y + h}V${y}`;
      for (let i = 0; i < teeth; i += 1) d += `L${x + i * t} ${y - 20}L${x + (i + 1) * t} ${y}`;
      return P(`${d}V${y + h}Z`, { f, st: 'var(--fa-steel)', sw: 2, cls: 'fa-body' });
    }
    const man = (x, y) => `<g style="fill:var(--fa-cl)" aria-hidden="true"><circle cx="${x}" cy="${y - 15}" r="4.6"/><path d="M${x - 6} ${y}v-4a6 6 0 0 1 12 0v4z"/></g>`;
    function belt(x1, x2, y) {
      let s = R(x1, y, x2 - x1, 16, { r: 8, f: 'var(--fa-steel)' });
      for (let x = x1 + 12; x < x2 - 6; x += 20) s += `<circle cx="${x}" cy="${y + 8}" r="4" style="fill:var(--fa-roll)"/>`;
      return s;
    }
    function pill(x, y, s, hot) {
      const w = wide(s) + 22;
      return R(x - w / 2, y - 13, w, 26, { r: 13, f: hot ? 'var(--fa-hot)' : 'var(--surface)', st: hot ? 'var(--brand)' : 'var(--line)', sw: 1.5 }) + T(x, y + 5, s, { s: 14, w: 700, a: 'middle', c: hot ? 'var(--brand)' : '' });
    }
    /** Бак парка: снизу вверх аренда, бронь, ремонт, сверху пусто — свободно */
    function tank(x, y, w, h, v, id) {
      const n = Math.max(v.total, 1);
      const u = h / n;
      let b = y + h;
      let s = `${R(x, y, w, h, { r: 10, f: 'var(--fa-free)' })}<clipPath id="fa-c${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10"/></clipPath><g clip-path="url(#fa-c${id})">`;
      for (const [k, fill] of [['rent', 'var(--fa-cl)'], ['reserve', 'url(#fa-hatch)'], ['service', 'var(--fa-srv)']]) {
        const hh = v[k] * u;
        b -= hh;
        if (hh) s += R(x, b + 1, w, Math.max(hh - 2, 1), { r: 0, f: fill });
      }
      for (let i = 1; i < n; i += 1) s += `<path d="M${x} ${y + i * u}h${i % 5 === 0 ? 12 : 6}" style="stroke:var(--fa-steel);stroke-opacity:.28"/>`;
      s += `</g>${R(x, y, w, h, { r: 10, f: 'none', st: 'var(--fa-steel)', sw: 2 })}`;
      const free = v.free * u;
      s += free > 50 ? T(x + w / 2, y + free / 2 + 2, v.free, { s: 30, w: 800, a: 'middle' }) + T(x + w / 2, y + free / 2 + 19, tr('свободно'), { s: 12.5, a: 'middle', c: 'var(--muted)', m: w - 10 })
        : free > 16 ? T(x + w / 2 + 3, y + free / 2 + 6, `${v.free} ${tr('своб.')}`, { s: 15, w: 800, a: 'middle' }) : '';
      const rent = v.rent * u;
      if (rent > 40) s += T(x + w / 2, y + h - rent / 2 + 1, v.rent, { s: 20, w: 800, a: 'middle', c: 'var(--fa-ink)' }) + T(x + w / 2, y + h - rent / 2 + 17, tr('в аренде'), { s: 12, a: 'middle', c: 'var(--fa-ink)' });
      else if (rent > 16) s += T(x + w / 2, y + h - rent / 2 + 5, `${v.rent} ${tr('в аренде')}`, { s: 13, w: 700, a: 'middle', c: 'var(--fa-ink)' });
      return s + T(x + w / 2, y + h + 21, typeName(v.type), { s: 15, w: 700, a: 'middle', m: w + 4 }) + T(x + w / 2, y + h + 39, tr('всего {n}', { n: v.total }), { s: 12.5, a: 'middle', c: 'var(--muted)' });
    }
    /** Блок, на который нажимают: всё внутри, поверх — прозрачная область нажатия */
    function hot(key, label, box, inner) {
      return `<g class="fa-b" data-fa-block="${key}" role="button" tabindex="0" aria-label="${esc(`${label}. ${tr(LAMP_TEXT[lampOf(key)])}`)}"><title>${esc(label)}</title>${inner}${R(...box, { r: 10, f: 'transparent', cls: 'fa-hit' })}</g>`;
    }
    const neckBox = (x, y, w, h) => R(x, y, w, h, { r: 14, f: 'var(--fa-hot)', st: 'var(--brand)', sw: 2.5, d: '7 5' });
    /** Легенда в строку: отступ — по длине слова на языке портала */
    const legend = (x, y, free = 'var(--fa-free)', max = 340) => {
      const names = LEGEND.map(([, n]) => tr(n));
      const wide = (n) => 15 + n.length * 6.6;
      const gap = Math.max(4, Math.min(16, (max - names.reduce((a, n) => a + wide(n), 0)) / 3));
      return LEGEND.map(([c], i) => {
        const at = x;
        x += wide(names[i]) + gap;
        return R(at, y + 0.5, 11, 11, { r: 3, f: i === 3 ? free : c, st: 'var(--fa-lost)', sw: 1 }) + T(at + 15, y + 10.5, names[i], { s: 12, c: 'var(--muted)' });
      }).join('');
    };
    const LEGEND = [['var(--fa-cl)', 'в аренде'], ['url(#fa-hatch)', 'в брони'], ['var(--fa-srv)', 'в ремонте'], ['var(--fa-free)', 'свободно']];

    /** Что показать под суммой в цехе расходов: статьи по убыванию */
    function shopLines(s) {
      const F = st.data;
      if (s.key === 'service') return [tr('{n} в ремонте, {j} {word}', { n: F.service.cars, j: F.service.jobs, word: pl(F.service.jobs, 'задача', 'задачи', 'задач') }), ...s.items.slice(0, 1).map((x) => `${tr(ITEM[x.key] || x.key)} ${num(x.thb)}`)];
      if (s.key === 'other') { const n = s.items.find((x) => x.key === 'other')?.count; return n ? [`${n} ${pl(n, 'запись без статьи', 'записи без статьи', 'записей без статьи')}`] : []; }
      return s.items.slice(0, 2).map((x) => `${tr(ITEM[x.key] || x.key)} ${num(x.thb)}`);
    }
    const revRows = () => [...st.data.money.byType].sort((a, b) => b.thb - a.thb).map((x) => [typeName(x.type), x.thb]).concat(st.data.money.rest ? [[tr('Без машины'), st.data.money.rest]] : []);
    const prevLine = () => { const p = st.data.money.prev; return p ? `${rangeName(p)}: ${thb(p.revenue)}` : ''; };
    const hostShort = (h) => h.replace(/\.(com|org)$/, '');
    const lateNote = () => st.data.gates.hosts.filter((h) => h.late && h.since && h.since <= st.data.range.toDay).map((h) => tr('{host}: счёт с {day}', { host: hostShort(h.host), day: dmy(h.since) }))[0] || '';
    /** Диалоги за период ещё не считались (учёт начался позже) — прочерк, а не ноль */
    const noDialogs = () => Boolean(st.data.dialogs.since) && st.data.dialogs.since > st.data.range.toDay;
    const dialogsN = () => (noDialogs() ? '—' : num(st.data.dialogs.total));
    const dialogsSub = () => (noDialogs() ? tr('счёт с {day}', { day: dmy(st.data.dialogs.since) }) : '');
    const gateDialog = () => (noDialogs() || !st.data.gates.total ? '—' : `≈ ${pct(st.data.dialogs.total, st.data.gates.total)}`);

    /* ------------------------------------------------------------ Вид «Завод», компьютер */

    function factoryScene() {
      const d = st.data;
      const q = reqs();
      const m = d.money;
      const G = 356;
      let s = DEFS + R(0, G + 16, 1096, 3, { r: 0, f: 'var(--fa-ground)' });
      if (d.rents.direct) {
        s += P('M556 34H878V74', { st: 'var(--fa-steel)', sw: 18 }) + P('M556 34H878V74', { st: 'var(--fa-cl2)', sw: 13 }) + R(550, 22, 10, 24, { r: 2, f: 'var(--fa-steel)' })
          + T(540, 29, `${d.rents.direct} ${pl(d.rents.direct, 'аренда началась без заявки', 'аренды начались без заявки', 'аренд началось без заявки')}`, { s: 14, w: 700, a: 'end' })
          + T(540, 46, tr('напрямую менеджеру или владельцу, повторные'), { s: 12.5, a: 'end', c: 'var(--muted)' });
      }
      s += belt(14, 770, G);

      // Цеха воронки: чем меньше людей дошло, тем ниже цех
      const cell = (key, name, value, sub, x, w, h, teeth, inner) => {
        const y = G - h;
        return hot(key, `${name}: ${value}`, [x - 4, y - 24, w + 8, h + 130], (neckOn(key) ? neckBox(x - 9, y - 34, w + 18, h + 34) : '') + shop(x, y, w, h, teeth) + lamp(x + w - 16, y + 10, lampOf(key))
          + T(x + 14, y + 28, name, { s: 16, w: 700, m: w - 42 }) + T(x + 14, y + 66, value, { s: String(value).length > 5 ? 29 : 33, w: 800, ls: '-.02em' }) + T(x + 14, y + 86, sub, { s: 12.5, c: 'var(--muted)', m: w - 22 }) + inner);
      };
      const bar = (x, y, w, name, value, max) => T(x, y, name, { s: 12 }) + T(x + w, y, num(value), { s: 12.5, w: 700, a: 'end' }) + R(x, y + 6, w, 6, { r: 3, f: 'var(--surface-2)' }) + (value > 0 ? R(x, y + 6, Math.max((w * value) / Math.max(max, 1), 4), 6, { r: 3, f: 'var(--fa-cl)' }) : '');
      const hostMax = Math.max(...d.gates.hosts.map((h) => h.n), 1);
      s += cell('gates', tr('Ворота'), num(d.gates.total), tr('зашли на сайты'), 24, 150, 238, 4,
        d.gates.hosts.map((h, i) => bar(38, G - 118 + i * 34, 122, h.host, h.n, hostMax)).join('') + T(38, G - 44, tr('от агентов'), { s: 12, m: 92 }) + T(160, G - 44, num(d.gates.agents), { s: 12.5, w: 700, a: 'end' }) + T(38, G - 20, lateNote(), { s: 12, c: 'var(--muted)', m: 128 })
        + badge(24, G + 74, 'gates', 190));
      const chMax = Math.max(...d.dialogs.byChannel.map((c) => c.n), 1);
      s += cell('dialogs', tr('Диалоги'), dialogsN(), dialogsSub() || tr('написали нам'), 232, 128, 196, 3,
        d.dialogs.byChannel.slice(0, 2).map((c, i) => bar(246, G - 78 + i * 30, 100, tr(CHANNEL[c.key] || c.key), c.n, chMax)).join('') + badge(232, G + 136, 'dialogs', 170));
      s += cell('requests', tr('Заявки'), num(q.total), tr('оставили заявку'), 412, 128, 162, 3,
        T(426, G - 46, tr('{n} ещё в работе', { n: q.work }), { s: 12.5, m: 106 }) + (q.waitAvg !== null ? T(426, G - 28, tr('ответ ≈ {n} мин', { n: q.waitAvg }), { s: 12.5, c: 'var(--muted)', m: 106 }) : '') + badge(412, G + 136, 'requests', 170));
      s += cell('bookings', tr('Брони'), num(q.reached), tr('дошли до брони'), 592, 126, 136, 3,
        (q.booked ? T(606, G - 26, tr('{n} ждут выдачи', { n: q.booked }), { s: 12.5, m: 104 }) : '') + badge(592, G + 74, 'bookings', 170));
      s += [186, 202, 218].map((x) => man(x - 3, G)).join('') + [376, 394].map((x) => man(x, G)).join('') + man(566, G);
      s += pill(203, G + 44, gateDialog(), neckOn('dialogs')) + pill(386, G + 44, pct(d.dialogs.withRequest, d.dialogs.base), neckOn('requests')) + pill(566, G + 44, pct(q.reached, q.total), neckOn('bookings'));
      // Лоток «Потеряли»
      s += P(`M296 ${G + 18}V${G + 84}M478 ${G + 18}V${G + 84}`, { st: 'var(--fa-lost)', sw: 2, d: '4 4' }) + R(232, G + 84, 306, 44, { r: 10, f: 'var(--surface-2)', st: 'var(--fa-lost)', sw: 1.5 })
        + T(290, G + 103, noDialogs() ? '—' : num(d.dialogs.without), { s: 15, w: 800, a: 'middle' }) + T(290, G + 119, tr('без заявки'), { s: 12, a: 'middle', c: 'var(--muted)', m: 92 }) + T(484, G + 103, num(q.lost), { s: 15, w: 800, a: 'middle' }) + T(484, G + 119, tr('отказались'), { s: 12, a: 'middle', c: 'var(--muted)', m: 92 })
        + T(387, G + 111, tr('Потеряли'), { s: 13, w: 700, a: 'middle', c: 'var(--muted)', m: 84 });

      // Парк: три бака
      const px = 764;
      const pw = 332;
      const py = 92;
      s += hot('fleet', tr('Парк: свободно {n} из {total}', { n: d.fleet.free, total: d.fleet.total }), [px - 4, py - 24, pw + 8, G - py + 160],
        (neckOn('fleet') ? neckBox(px - 9, py - 34, pw + 18, G - py + 34) : '') + shop(px, py, pw, G - py, 5, 'var(--fa-shop2)') + lamp(px + pw - 18, py + 8, lampOf('fleet'))
        + T(px + 16, py + 26, tr('Парк'), { s: 18, w: 700 }) + T(px + 34 + wide(tr('Парк')) * 1.2, py + 26, `${d.fleet.total} ${pl(d.fleet.total, 'единица сейчас', 'единицы сейчас', 'единиц сейчас')}`, { s: 13, c: 'var(--muted)' })
        + d.fleet.types.map((x, i) => tank(px + 16 + i * 103, py + 42, 94, 172, x, i)).join('')
        + legend(px + 2, G + 30, 'var(--fa-free)', 286)
        + badge(px + 2, G + 56, 'fleet', 180)
        + T(px + 2, G + 104, tr('Простой ≈ {sum} в день', { sum: thb(Math.round(d.fleet.idle.thb / 100) * 100) }), { s: 14.5, w: 800 })
        + T(px + 2, G + 122, tr('{n} свободных по самой низкой цене', { n: d.fleet.idle.n }), { s: 12.5, c: 'var(--muted)', m: 300 }));

      // Выручка
      const mx = 1150;
      const mw = 306;
      const my = 92;
      s += P(`M${px + pw} 236H${mx}`, { st: 'var(--fa-steel)', sw: 34 }) + P(`M${px + pw} 236H${mx}`, { st: 'var(--fa-mo)', sw: 28 })
        + T((px + pw + mx) / 2, 232, d.rents.started, { s: 14, w: 800, a: 'middle', c: '#fff' }) + T((px + pw + mx) / 2, 246, pl(d.rents.started, 'аренда', 'аренды', 'аренд'), { s: 11, a: 'middle', c: '#fff' });
      const rows = revRows();
      const rowMax = Math.max(...rows.map((x) => x[1]), 1);
      const step = rows.length > 3 ? 29 : 36;
      s += R(mx, G + 16, mw, 3, { r: 0, f: 'var(--fa-ground)' }) + hot('money', `${tr('Выручка')}: ${thb(m.revenue)}`, [mx - 4, my - 24, mw + 8, G - my + 130],
        shop(mx, my, mw, G - my, 4) + lamp(mx + mw - 18, my + 8, lampOf('money')) + T(mx + 16, my + 28, tr('Выручка'), { s: 16, w: 700 }) + T(mx + 16, my + 66, thb(m.revenue), { s: 33, w: 800, ls: '-.02em' }) + T(mx + 16, my + 86, prevLine(), { s: 12.5, c: 'var(--muted)' })
        + rows.map(([n, v], i) => { const y = my + 114 + i * step; return T(mx + 16, y, n, { s: 13 }) + T(mx + mw - 16, y, thb(v), { s: 13, w: 700, a: 'end' }) + R(mx + 16, y + 6, mw - 32, 8, { r: 4, f: 'var(--surface-2)' }) + (v > 0 ? R(mx + 16, y + 6, Math.max(((mw - 32) * v) / rowMax, 4), 8, { r: 4, f: 'var(--fa-mo)' }) : ''); }).join('')
        + badge(mx, G + 30, 'money', 170) + (d.doubts.thb ? T(mx, G + 74, tr('под сомнением'), { s: 12.5, c: 'var(--muted)' }) + T(mx, G + 92, thb(d.doubts.thb), { s: 14, w: 700 }) : ''));

      // Труба денег: толщина = доля. Расходов больше, чем выручки, — остаток в минусе, труба к сейфу не доходит
      const out = outSum();
      const k = 56 / Math.max(m.revenue, out, 1);
      const pipeY = 570;
      const main = Math.max(m.revenue * k, m.revenue > 0 ? 6 : 0);
      const cost = Math.max(out * k, out > 0 ? 5 : 0);
      const prof = m.profit > 0 ? Math.max(m.profit * k, 3) : 0;
      const vx = mx + mw - 70;
      const L = vx - main / 2;
      const right = vx + main / 2;
      const PL = Math.max(right - prof, L);
      const SY = 664;
      if (main || cost) {
        s += P(`M${L} ${G + 19}H${right}${prof ? `V${SY + 4}H${PL}` : ''}V${pipeY + cost / 2}${cost ? `H96V${pipeY - cost / 2}` : ''}H${L}Z`, { f: 'var(--fa-mo)', st: 'var(--fa-steel)', sw: 3 });
        s += T(96, pipeY - cost / 2 - 10, m.investors ? tr('Расходы {a} и доля инвесторов {b}', { a: thb(m.expenses), b: thb(m.investors) }) : tr('Расходы {a}', { a: thb(m.expenses) }), { s: 14, w: 700 });
      } else s += T(96, pipeY, tr('Денег за этот период ещё нет'), { s: 14, w: 700, c: 'var(--muted)' });

      // Цеха расходов
      const cw = 172;
      SHOP_ORDER.forEach((key, i) => {
        const x = m.shops.find((y) => y.key === key);
        const left = 24 + i * (cw + 14);
        const y = 640;
        const w = Math.max(x.thb * k, 2.5);
        if (x.thb > 0) s += P(`M${left + cw / 2} ${pipeY + cost / 2}V${y - 14}`, { st: 'var(--fa-steel)', sw: w + 5 }) + P(`M${left + cw / 2} ${pipeY + cost / 2 - 1}V${y - 13}`, { st: 'var(--fa-mo)', sw: w });
        s += hot(key, `${tr(SHOP[key])}: ${thb(x.thb)}`, [left - 3, y - 22, cw + 6, 172], (neckOn(key) ? neckBox(left - 6, y - 30, cw + 12, 182) : '') + shop(left, y, cw, 146, 4) + lamp(left + cw - 14, y + 8, lampOf(key))
          + T(left + 12, y + 25, tr(SHOP[key]), { s: 14.5, w: 700, m: cw - 40 }) + T(left + 12, y + 54, thb(x.thb), { s: 21, w: 800, ls: '-.01em' }) + shopLines(x).map((t, j) => T(left + 12, y + 76 + j * 17, t, { s: 12.5, c: 'var(--muted)', m: cw - 22 })).join('') + badge(left + 10, y + 112, key, cw - 20));
      });
      s += P(`M1082 ${G + 19}V${pipeY - cost / 2 - 3}M1082 ${pipeY + cost / 2 + 3}V622`, { st: 'var(--fa-srv)', sw: 9, d: '7 4' }) + T(1072, G + 148, tr('в ремонт и обратно'), { s: 12.5, a: 'end', c: 'var(--muted)' });

      // Сейф
      const minus = m.profit < 0;
      s += hot('safe', `${tr('Чистый остаток')}: ${thb(m.profit)}`, [mx - 4, SY - 4, mw + 8, 158], R(mx, SY, mw, 150, { r: 16, f: minus ? 'var(--fa-minus)' : 'var(--fa-safe)', cls: 'fa-body' }) + R(mx + 10, SY + 10, mw - 20, 130, { r: 10, f: 'none', st: 'rgba(255,255,255,.28)', sw: 2 })
        + T(mx + 26, SY + 38, tr(minus ? 'Ушло больше, чем пришло' : 'Чистый остаток'), { s: 15, w: 600, c: 'var(--fa-safe-t)', m: minus ? 254 : 210 }) + T(mx + 26, SY + 80, thb(m.profit), { s: 35, w: 800, c: '#fff', ls: '-.02em' })
        + T(mx + 26, SY + 102, m.revenue > 0 && !minus ? tr('{p} выручки', { p: pct(m.profit, m.revenue) }) : tr('за {period}', { period: inText(d.range) }), { s: 13.5, c: 'var(--fa-safe-t)' })
        + (m.owner < 0 ? T(mx + 26, SY + 122, tr('из них владелец взял {sum}', { sum: thb(-m.owner) }), { s: 12.5, c: 'var(--fa-safe-t)', m: 258 }) : '')
        + (!minus ? `<g style="fill:none;stroke:var(--fa-safe-t);stroke-width:3"><circle cx="${mx + 262}" cy="${SY + 40}" r="16"/><path d="M${mx + 262} ${SY + 28}v24M${mx + 250} ${SY + 40}h24"/></g>` : ''));
      return `<svg class="fa-svg" viewBox="0 0 1480 834" role="group" aria-label="${esc(tr('Схема бизнеса'))}">${s}</svg>`;
    }

    /* ------------------------------------------------------------ Вид «Завод», телефон */

    const lampHtml = (key) => `<i class="fa-lp is-${lampOf(key)}" role="img" aria-label="${esc(tr(LAMP_TEXT[lampOf(key)]))}"></i>`;
    const badgeHtml = (key) => { const x = badgeText(key); return x ? `<span class="fa-bd is-${lampOf(key)}">${lampOf(key) === 'err' ? '⚠' : '?'} ${esc(x)}</span>` : ''; };
    const barRow = (name, value, max, text, kind = 'mo', extra = '') => `<div class="fa-rw"${extra}><span>${esc(name)}</span><i><u class="is-${kind}" style="width:${value > 0 ? Math.max((value / Math.max(max, 1)) * 100, 2) : 0}%"></u></i><b>${text}</b></div>`;
    const legendHtml = () => `<div class="fa-lg">${['cl', 'res', 'srv', 'free'].map((k, i) => `<span><i class="is-${k}"></i>${esc(tr(LEGEND[i][1]))}</span>`).join('')}</div>`;
    const idleHtml = () => `<p>${esc(tr('Простой ≈ {sum} в день', { sum: thb(Math.round(st.data.fleet.idle.thb / 100) * 100) }))}</p>`;
    const safeHtml = () => {
      const m = st.data.money;
      return `<button type="button" class="fa-sf${m.profit < 0 ? ' is-minus' : ''}" data-fa-block="safe"><span>${esc(tr(m.profit < 0 ? 'Ушло больше, чем пришло' : 'Чистый остаток'))}</span><b>${thb(m.profit)}</b>
        ${m.revenue > 0 && m.profit >= 0 ? `<span>${esc(tr('{p} выручки', { p: pct(m.profit, m.revenue) }))}</span>` : ''}${m.owner < 0 ? `<span>${esc(tr('из них владелец взял {sum}', { sum: thb(-m.owner) }))}</span>` : ''}</button>`;
    };
    const shopRows = () => {
      const max = Math.max(...st.data.money.shops.map((s) => s.thb), 1);
      return [...st.data.money.shops].sort((a, b) => b.thb - a.thb).map((s) => `<button type="button" class="fa-rwb" data-fa-block="${s.key}">${lampHtml(s.key)}${barRow(tr(SHOP[s.key]), s.thb, max, num(s.thb), 'srv')}</button>`).join('');
    };

    function factoryPhone() {
      const d = st.data;
      const q = reqs();
      const m = d.money;
      const stage = (key, name, sub, value, w) => `<button type="button" class="fa-st${neckOn(key) ? ' is-neck' : ''}" style="width:${w}%" data-fa-block="${key}">${lampHtml(key)}<span><b>${esc(name)}</b><small>${esc(sub)}</small></span><strong>${typeof value === 'string' ? value : num(value)}</strong></button>`;
      const conv = (p, note, on) => `<div class="fa-cv${on ? ' is-neck' : ''}"><b>${esc(p)}</b><i></i><span>${esc(note)}</span></div>`;
      const rows = revRows();
      const max = Math.max(...rows.map((x) => x[1]), 1);
      return `<div class="fa-ph">
        ${stage('gates', tr('Ворота'), badgeText('gates') || tr('зашли на сайты'), d.gates.total, 100)}
        ${conv(gateDialog(), '', neckOn('dialogs'))}
        ${stage('dialogs', tr('Диалоги'), dialogsSub() || badgeText('dialogs') || d.dialogs.byChannel.slice(0, 2).map((c) => `${tr(CHANNEL[c.key] || c.key)} ${c.n}`).join(', '), dialogsN(), 90)}
        ${conv(pct(d.dialogs.withRequest, d.dialogs.base), noDialogs() ? '' : tr('{n} без заявки', { n: d.dialogs.without }), neckOn('requests'))}
        ${stage('requests', tr('Заявки'), tr('{n} ещё в работе', { n: q.work }), q.total, 80)}
        ${conv(pct(q.reached, q.total), tr('{n} отказались', { n: q.lost }), neckOn('bookings'))}
        ${stage('bookings', tr('Брони'), badgeText('bookings') || tr('{n} ждут выдачи', { n: q.booked }), q.reached, 70)}
        ${conv('', d.rents.direct ? tr('+ {n} без заявки', { n: d.rents.direct }) : '')}
        <button type="button" class="fa-cd${neckOn('fleet') ? ' is-neck' : ''}" data-fa-block="fleet"><span class="fa-hd"><b>${esc(tr('Парк'))}</b><small>${d.fleet.total} ${esc(pl(d.fleet.total, 'единица сейчас', 'единицы сейчас', 'единиц сейчас'))}</small>${lampHtml('fleet')}</span>
          <svg viewBox="0 0 334 216" aria-hidden="true">${DEFS}${d.fleet.types.map((x, i) => tank(2 + i * 114, 4, 102, 166, x, i)).join('')}</svg>${legendHtml()}${idleHtml()}${badgeHtml('fleet')}</button>
        <div class="fa-pp"><span>${d.rents.started} ${esc(pl(d.rents.started, 'аренда', 'аренды', 'аренд'))}</span></div>
        <button type="button" class="fa-cd" data-fa-block="money"><span class="fa-hd"><b>${esc(tr('Выручка'))}</b><small>${esc(prevLine())}</small>${lampHtml('money')}</span><strong class="fa-big">${thb(m.revenue)}</strong>
          ${rows.map(([n, v]) => barRow(n, v, max, num(v))).join('')}${badgeHtml('money')}</button>
        <div class="fa-pp"></div>
        <div class="fa-cd${neckOn('service') ? ' is-neck' : ''}"><span class="fa-hd"><b>${esc(tr('Ушло {sum}', { sum: thb(outSum()) }))}</b></span>${shopRows()}</div>
        <div class="fa-pp fa-pp--thin"></div>
        ${safeHtml()}</div>`;
    }

    /* ------------------------------------------------------------ «Обзор»: завод в уменьшенном виде */

    /**
     * Видно сразу, без нажатий (решение владельца 30.12): воронка, парк, деньги и узкое место.
     * Нажали на цех — то же окно с причинами, что на большом экране; «Подробнее» — весь завод
     */
    function preview() {
      const d = st.data;
      const wrap = (inner) => `<section class="card fa fa-mini" data-fa-mini aria-label="${esc(tr('Завод'))}">
        <div class="fa-mt"><h2>🏭 ${esc(tr('Завод'))}</h2><span>${d ? esc(rangeName(d.range)) : ''}</span>
          <button type="button" class="btn btn--small" data-tab="factory">${esc(tr('Подробнее'))} ›</button></div>${inner}</section>`;
      if (!d) return wrap(st.failed ? failedHtml() : `<div class="fa-wait"><span class="spinner" aria-hidden="true"></span> ${esc(tr('Собираю цифры…'))}</div>`);
      const q = reqs();
      const m = d.money;
      const shopBtn = (key, name, value, sub, h) => `<button type="button" class="fa-ms${neckOn(key) ? ' is-neck' : ''}" style="min-height:${h}px" data-fa-block="${key}">${lampHtml(key)}<b>${esc(name)}</b><strong>${esc(value)}</strong><small>${esc(sub)}</small></button>`;
      const step = (i, value, on) => `<b class="${on ? 'is-neck' : ''}" style="left:${i * 25}%">${esc(value)}</b>`;
      const sum = (k) => d.fleet.types.reduce((a, x) => a + (x[k] || 0), 0);
      const strip = [['rent', 'cl'], ['reserve', 'res'], ['service', 'srv'], ['free', 'free']].map(([k, c]) => [sum(k), c]).filter(([n]) => n > 0)
        .map(([n, c]) => `<i class="is-${c}" style="flex:${n}">${n}</i>`).join('');
      const max = Math.max(m.revenue, outSum(), 1);
      return wrap(`<div class="fa-mg">
        <div class="fa-mf"><div class="fa-mr">
            ${shopBtn('gates', tr('Ворота'), num(d.gates.total), badgeText('gates') || tr('зашли на сайты'), 112)}
            ${shopBtn('dialogs', tr('Диалоги'), dialogsN(), badgeText('dialogs') || dialogsSub() || tr('написали нам'), 102)}
            ${shopBtn('requests', tr('Заявки'), num(q.total), badgeText('requests') || tr('{n} ещё в работе', { n: q.work }), 92)}
            ${shopBtn('bookings', tr('Брони'), num(q.reached), badgeText('bookings') || tr('дошли до брони'), 82)}
          </div>
          <div class="fa-mb">${step(1, gateDialog(), neckOn('dialogs'))}${step(2, pct(d.dialogs.withRequest, d.dialogs.base), neckOn('requests'))}${step(3, pct(q.reached, q.total), neckOn('bookings'))}</div></div>
        <button type="button" class="fa-cd${neckOn('fleet') ? ' is-neck' : ''}" data-fa-block="fleet"><span class="fa-hd"><b>${esc(tr('Парк'))}</b><small>${d.fleet.total} ${esc(pl(d.fleet.total, 'единица сейчас', 'единицы сейчас', 'единиц сейчас'))}</small>${lampHtml('fleet')}</span>
          <span class="fa-strip">${strip}</span>${legendHtml()}${idleHtml()}</button>
        <div class="fa-mm"><button type="button" class="fa-cd" data-fa-block="money"><span class="fa-hd"><b>${esc(tr('Деньги'))}</b><small>${esc(badgeText('money'))}</small>${lampHtml('money')}</span>
            ${barRow(tr('Выручка'), m.revenue, max, thb(m.revenue))}${barRow(tr('Расходы'), outSum(), max, thb(outSum()), 'srv')}</button>
          <button type="button" class="fa-sf${m.profit < 0 ? ' is-minus' : ''}" data-fa-block="safe"><span>${esc(tr(m.profit < 0 ? 'Ушло больше, чем пришло' : 'Чистый остаток'))}</span><b>${thb(m.profit)}</b></button></div>
      </div>${neckHtml()}`);
    }
    /** Цифры пришли — перерисовать только этот блок: остальной «Обзор» и прокрутка остаются на месте */
    function paintPreview() {
      const el = document.querySelector('[data-fa-mini]');
      if (el) el.outerHTML = preview();
    }

    /* ------------------------------------------------------------ Вид «Потоки» */

    const rib = (x0, y0, x1, y1, h, c, o = 0.42) => { const mid = (x0 + x1) / 2; return h > 0 ? P(`M${x0} ${y0}C${mid} ${y0} ${mid} ${y1} ${x1} ${y1}V${y1 + h}C${mid} ${y1 + h} ${mid} ${y0 + h} ${x0} ${y0 + h}Z`, { f: c, o }) : ''; };
    const node = (x, y, h, c) => R(x, y, 12, Math.max(h, 2), { r: 3, f: c });
    const lab = (x, y, n, v, a = 'start') => T(x, y, n, { s: 14, w: 700, a }) + T(x, y + 18, v, { s: 13.5, a, c: 'var(--muted)' });

    function flowsScene() {
      const d = st.data;
      const q = reqs();
      const m = d.money;
      const O = 'var(--fa-cl)';
      const gray = 'var(--fa-lost)';
      let s = DEFS;
      let over = '';
      // Часть карточки открывает своё окно: сейф, статья расходов, диалоги, заявки
      const spot = (key, label, x, y, w, hh) => { over += hot(key, label, [x, y, w, Math.max(hh, 24)], ''); };
      const card = (key, label, x, y, w, h, inner) => hot(key, label, [x, y, w, h], R(x, y, w, h, { r: 16, f: 'var(--surface)', cls: 'fa-body' }) + inner);

      // Клиенты: от диалога до аренды
      const top = 92;
      // Не в счёт: заявка уже была или только нажали «Старт» — третья лента, до заявок не доходит
      const skip = d.dialogs.had + d.dialogs.empty;
      const base = Math.max(Math.max(q.total, d.dialogs.withRequest) + d.dialogs.without + skip, q.total + 30, d.rents.started * 2, 1);
      const u = (skip ? 166 : 194) / base;
      const h = (n) => n * u;
      let c = T(48, 42, tr('Клиенты'), { s: 18, w: 700 }) + T(48, 62, tr('от первого сообщения до аренды'), { s: 13, c: 'var(--muted)' });
      if (!d.dialogs.total && !q.total && !d.rents.started) c += T(474, 180, tr('За этот период клиентов ещё не было'), { s: 15, a: 'middle', c: 'var(--muted)' });
      else {
        const without = Math.max(top + h(Math.max(q.total, d.dialogs.withRequest)) + 30, 0);
        c += node(170, top, h(d.dialogs.total), O) + lab(158, top + Math.max(h(d.dialogs.total) / 2 - 6, 10), tr('Диалоги'), dialogsSub() || num(d.dialogs.total), 'end');
        c += rib(182, top, 372, top, h(d.dialogs.withRequest), O) + rib(182, top + h(d.dialogs.withRequest), 372, without, h(d.dialogs.without), gray, 0.3) + (d.dialogs.without ? node(372, without, h(d.dialogs.without), gray) + lab(394, without + Math.max(h(d.dialogs.without) / 2 - 4, 8), tr('Без заявки'), `${num(d.dialogs.without)}, ${pct(d.dialogs.without, d.dialogs.base)}`) : '');
        c += node(372, top, h(q.total), O) + T(378, top - 9, `${tr('Заявки')} ${num(q.total)}`, { s: 14, w: 700, a: 'middle' });
        if (skip) {
          const ySkip = without + Math.max(h(d.dialogs.without) + 14, 40);
          c += rib(182, top + h(d.dialogs.withRequest + d.dialogs.without), 372, ySkip, h(skip), gray, 0.18) + node(372, ySkip, h(skip), 'var(--fa-free2)') + lab(394, ySkip + Math.max(h(skip) / 2 - 4, 8), tr('Не в счёт'), num(skip));
        }
        spot('dialogs', `${tr('Диалоги')}: ${num(d.dialogs.total)}`, 90, top, 96, h(d.dialogs.total));
        spot('requests', `${tr('Заявки')}: ${num(q.total)}`, 330, top - 24, 100, h(q.total) + 24);
        // Куда разошлись заявки: дошли, в работе, отказались — подписи не ближе 34 px
        const y1 = top - 8;
        const y2 = Math.max(y1 + h(q.reached) + 24, y1 + 44);
        const y3 = Math.max(y2 + h(q.work) + 18, y2 + 42);
        c += rib(384, top, 604, y1, h(q.reached), O, 0.55) + rib(384, top + h(q.reached), 604, y2, h(q.work), 'var(--fa-work)', 0.6) + rib(384, top + h(q.reached + q.work), 604, y3, h(q.lost), gray, 0.35);
        c += node(604, y1, h(q.reached), 'var(--brand)') + node(604, y2, h(q.work), 'var(--fa-work)') + node(604, y3, h(q.lost), gray);
        c += lab(626, y2 + h(q.work) / 2 - 2, tr('В работе'), num(q.work)) + lab(626, y3 + h(q.lost) / 2 - 2, tr('Отказались'), num(q.lost)) + T(610, y1 - 9, `${tr('Брони')} ${num(q.reached)}`, { s: 14, w: 700, a: 'middle', c: neckOn('bookings') ? 'var(--brand)' : '' });
        // Из броней — в аренды; остальные аренды начались без заявки
        const via = Math.min(d.rents.viaRequest, d.rents.started);
        const yW = Math.max(y1 + h(d.rents.started) + 26, y1 + 78);
        c += rib(616, y1, 790, y1, h(Math.min(via, q.rent + q.done)), O, 0.55) + rib(616, y1 + h(q.reached - q.booked), 790, yW, h(q.booked), O, 0.3) + (q.booked ? node(790, yW, h(q.booked), 'var(--fa-work)') + lab(810, yW + 6, tr('Ждут выдачи'), num(q.booked)) : '');
        const yD = Math.min(296, 320 - h(d.rents.direct) / 2);
        c += rib(690, yD - h(d.rents.direct) / 2, 790, y1 + h(via), h(d.rents.direct), 'var(--fa-cl2)', 0.6) + node(790, y1, h(d.rents.started), O) + lab(810, y1 + 16, tr('Аренды'), num(d.rents.started));
        if (d.rents.direct) c += T(684, yD + 2, tr('{n} без заявки', { n: d.rents.direct }), { s: 14, w: 700, a: 'end' }) + T(684, yD + 19, tr('напрямую и повторные'), { s: 12.5, a: 'end', c: 'var(--muted)' });
      }
      s += card('bookings', tr('Клиенты'), 24, 8, 900, 330, c);

      // Парк: полосы
      const maxT = Math.max(...d.fleet.types.map((x) => x.total), 1);
      const uf = 366 / maxT;
      let f = T(964, 42, tr('Парк'), { s: 18, w: 700 }) + T(964, 62, `${d.fleet.total} ${pl(d.fleet.total, 'единица сейчас', 'единицы сейчас', 'единиц сейчас')}`, { s: 13, c: 'var(--muted)' }) + lamp(1432, 26, lampOf('fleet'));
      [...d.fleet.types].reverse().forEach((x, i) => {
        const y = 100 + i * 60;
        let left = 1064;
        f += T(964, y + 20, typeName(x.type), { s: 14, w: 700 });
        [['rent', O], ['reserve', 'url(#fa-hatch)'], ['service', 'var(--fa-srv)'], ['free', 'var(--fa-free2)']].forEach(([k, fill]) => {
          if (!x[k]) return;
          const w = x[k] * uf;
          f += R(left, y, w - 2, 30, { r: 4, f: fill });
          if ((k === 'rent' || k === 'free') && w > 20) f += T(left + w / 2 - 1, y + 20, x[k], { s: 14, w: 800, a: 'middle', c: k === 'rent' ? 'var(--fa-ink)' : '' });
          left += w;
        });
      });
      f += legend(964, 282, 'var(--fa-free2)', 470)
        + T(964, 322, [tr('Простой ≈ {sum} в день', { sum: thb(Math.round(d.fleet.idle.thb / 100) * 100) }), badgeText('fleet')].filter(Boolean).join(', '), { s: 13.5, w: 600 });
      s += card('fleet', tr('Парк: свободно {n} из {total}', { n: d.fleet.free, total: d.fleet.total }), 940, 8, 516, 330, f);

      // Деньги: слева — откуда, справа — куда ушли
      let g = T(48, 390, tr('Деньги'), { s: 18, w: 700 }) + T(48, 410, tr('выручка, расходы, остаток'), { s: 13, c: 'var(--muted)' });
      const G = 'var(--fa-mo)';
      const all = Math.max(m.revenue, outSum());
      if (all <= 0) g += T(740, 600, tr('Денег за этот период ещё нет'), { s: 15, a: 'middle', c: 'var(--muted)' });
      else {
        const k = 320 / all;
        const bx = 590;
        const src = revRows().filter((x) => x[1] > 0).map(([n, v]) => [n, v, G]);
        if (m.profit < 0) src.push([tr('Не хватило, взяли из запаса'), -m.profit, 'var(--fa-er)']);
        let a = 436;
        let b = 452;
        for (const [n, v, col] of src) {
          const hh = Math.max(v * k, 1);
          g += node(210, a, hh, col) + lab(198, a + hh / 2 - 3, n, thb(v), 'end') + rib(222, a, bx, b, hh, col, 0.34);
          a += Math.max(hh + 18, 44);
          b += hh;
        }
        g += node(bx, 452, 320, G) + T(bx + 6, 440, `${tr('Выручка')} ${thb(m.revenue)}`, { s: 15, w: 800, a: 'middle' });
        const dst = [...(m.profit > 0 ? [['safe', tr('Чистый остаток'), m.profit]] : []), ...[...m.shops].filter((x) => x.thb > 0).sort((x, y) => y.thb - x.thb).map((x) => [x.key, tr(SHOP[x.key]), x.thb])];
        let y = 452;
        let ty = 424;
        dst.forEach(([key, n, v]) => {
          const hh = v * k;
          const safe = key === 'safe';
          g += rib(bx + 12, y, 1050, ty, hh, safe ? G : 'var(--fa-srv)', safe ? 0.4 : 0.3) + node(1050, ty, hh, safe ? G : 'var(--fa-srv)');
          if (safe && hh > 84) g += T(1076, ty + hh / 2 - 8, n, { s: 16, w: 700 }) + T(1076, ty + hh / 2 + 26, thb(v), { s: 31, w: 800 }) + T(1076, ty + hh / 2 + 48, tr('{p} выручки', { p: pct(v, m.revenue) }), { s: 13.5, c: 'var(--muted)' });
          else g += T(1076, ty + hh / 2 + 5, `${n}: ${thb(v)}`, { s: 14, w: 600 }) + T(1432, ty + hh / 2 + 5, pct(v, Math.max(m.revenue, 1)), { s: 13.5, a: 'end', c: 'var(--muted)' });
          spot(key, `${n}: ${thb(v)}`, 1050, ty - 3, 390, hh + 6);
          y += hh;
          ty += Math.max(hh + 14, 27);
        });
        if (m.profit < 0) g += T(1076, Math.min(ty + 20, 864), `${tr('Остаток')}: ${thb(m.profit)}`, { s: 15, w: 800, c: 'var(--fa-er)' });
      }
      const btx = badgeText('money');
      if (btx) g += badge(1440 - wide(btx) - 36, 374, 'money') + (d.doubts.thb ? T(1430 - wide(btx) - 36, 391, `${tr('под сомнением')} ${thb(d.doubts.thb)}`, { s: 12.5, c: 'var(--muted)', a: 'end' }) : '');
      s += card('money', `${tr('Выручка')}: ${thb(m.revenue)}`, 24, 354, 1432, 526, g);
      return `<svg class="fa-svg" viewBox="0 0 1480 896" role="group" aria-label="${esc(tr('Потоки'))}">${s}${over}</svg>`;
    }

    /** «Потоки» на телефоне: те же доли полосами */
    function flowsPhone() {
      const d = st.data;
      const q = reqs();
      const m = d.money;
      const strip = (parts, total) => `<div class="fa-strip">${parts.filter((p) => p[1] > 0).map(([cls, n]) => `<i class="is-${cls}" style="flex:${n}">${n / Math.max(total, 1) > 0.09 ? num(n) : ''}</i>`).join('') || '<i class="is-free" style="flex:1"></i>'}</div>`;
      const line = (name, total, parts, note) => `<div class="fa-fl"><span><b>${esc(name)}</b><strong>${num(total)}</strong></span>${strip(parts, total)}<small>${esc(note)}</small></div>`;
      const rows = revRows();
      const max = Math.max(...rows.map((x) => x[1]), 1);
      return `<div class="fa-ph">
        <button type="button" class="fa-cd" data-fa-block="bookings"><span class="fa-hd"><b>${esc(tr('Клиенты'))}</b>${lampHtml('bookings')}</span>
          ${line(tr('Диалоги'), d.dialogs.total, [['cl', d.dialogs.withRequest], ['lost', d.dialogs.without], ['free', d.dialogs.had + d.dialogs.empty]], dialogsSub() || tr('с заявкой {a}, без заявки {b}, не в счёт {c}', { a: d.dialogs.withRequest, b: d.dialogs.without, c: d.dialogs.had + d.dialogs.empty }))}
          ${line(tr('Заявки'), q.total, [['cl', q.reached], ['res', q.work], ['lost', q.lost]], tr('дошли до брони {a}, в работе {b}, отказались {c}', { a: q.reached, b: q.work, c: q.lost }))}
          ${line(tr('Аренды'), d.rents.started, [['cl', d.rents.viaRequest], ['res', d.rents.direct]], tr('по заявкам {a}, без заявки {b}', { a: d.rents.viaRequest, b: d.rents.direct }))}</button>
        <button type="button" class="fa-cd" data-fa-block="fleet"><span class="fa-hd"><b>${esc(tr('Парк'))}</b><small>${d.fleet.total} ${esc(pl(d.fleet.total, 'единица сейчас', 'единицы сейчас', 'единиц сейчас'))}</small>${lampHtml('fleet')}</span>
          ${[...d.fleet.types].reverse().map((x) => line(typeName(x.type), x.total, [['cl', x.rent], ['res', x.reserve], ['srv', x.service], ['free', x.free]], tr('свободно {n}', { n: x.free }))).join('')}${legendHtml()}${idleHtml()}</button>
        <button type="button" class="fa-cd" data-fa-block="money"><span class="fa-hd"><b>${esc(tr('Выручка'))}</b><small>${esc(prevLine())}</small>${lampHtml('money')}</span><strong class="fa-big">${thb(m.revenue)}</strong>${rows.map(([n, v]) => barRow(n, v, max, num(v))).join('')}</button>
        <div class="fa-cd"><span class="fa-hd"><b>${esc(tr('Ушло {sum}', { sum: thb(outSum()) }))}</b></span>${shopRows()}</div>
        ${safeHtml()}</div>`;
    }

    /* ------------------------------------------------------------ Окно блока */

    const dlgEl = () => document.getElementById('fa-dialog');
    function openBlock(key) {
      st.block = key;
      let dlg = dlgEl();
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'fa-dialog';
        dlg.className = 'fa-dlg';
        dlg.addEventListener('close', () => { st.block = null; });
        dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
        document.body.append(dlg);
      }
      paintDialog();
      if (!dlg.open) dlg.showModal();
      dlg.scrollTop = 0;
    }
    function paintDialog() {
      const x = blockHtml(st.block);
      dlgEl().setAttribute('aria-label', x.title);
      dlgEl().innerHTML = `<div class="fa-dh"><div><h2>${esc(x.title)}</h2><p>${esc(x.sub || '')}</p></div><button type="button" class="icon-btn icon-btn--plain" data-fa-close aria-label="${esc(tr('Закрыть'))}">×</button></div>${x.html}`;
    }
    const h3 = (s) => `<h3>${esc(s)}</h3>`;
    const goRow = (n, text, attr, cls = '') => `<button type="button" class="fa-go" ${attr}><b class="${cls}">${esc(String(n))}</b><span>${esc(text)}</span><i aria-hidden="true">›</i></button>`;
    const link = (text, attr) => `<button type="button" class="btn btn--small" ${attr}>${esc(text)}</button>`;
    const reqRows = (list, side) => `<div class="fa-list">${list.map((r) => `<button type="button" class="fa-go" data-fa-req="${r.id}"><b>#${r.id}</b><span>${esc(r.model || (['car', 'motorcycle', 'scooter'].includes(r.type) ? typeName(r.type) : r.name) || tr('без модели'))}</span><small>${esc(side(r))}</small><i aria-hidden="true">›</i></button>`).join('')}</div>`;
    const ASK_ATTR = { unc: 'data-an-ovtab="unc"', wait: 'data-an-ovtab="wait"', learn: 'data-fa-go="learn"', inventory: 'data-fa-go="inventory"', service: 'data-fa-go="service"', finance: 'data-fa-go="finance"' };
    /** «Что исправить»: строки ⚠ «Обзора» и вопросы числом */
    function fixHtml(key) {
      const b = st.data.blocks[key];
      if (!b || (!b.errors && !b.warns)) return `${h3(tr('Что исправить'))}<p class="fa-ok">✓ ${esc(tr('Ошибок и вопросов нет'))}</p>`;
      const asks = b.asks.map((a) => { const [text, to] = ASK[a.key] || [a.key, 'wait']; return goRow(a.n, tr(text) + (a.thb ? `: ${thb(a.thb)}` : ''), ASK_ATTR[to], a.level === 'error' ? 'is-err' : 'is-warn'); }).join('');
      return h3(tr('Что исправить')) + asks + (b.list.length ? `<div class="fa-prob">${b.list.map((p) => ctx.problemItem(p)).join('')}</div>` : '');
    }
    const convRows = (list) => {
      const max = Math.max(...list.map((x) => (x[2] ? x[1] / x[2] : 0)), 0.01);
      return list.map(([n, a, b]) => barRow(n, b ? a / b : 0, max, `${pct(a, b)} <em>${esc(tr('{a} из {b}', { a, b }))}</em>`, 'cl')).join('');
    };
    const fact = (name, value) => `<div class="fa-ft"><span>${esc(name)}</span><b>${value}</b></div>`;

    function blockHtml(key) {
      const d = st.data;
      const q = reqs();
      const m = d.money;
      const period = inText(d.range);
      if (key === 'gates') {
        const max = Math.max(...d.gates.hosts.map((h) => h.n), 1);
        return { title: tr('Ворота'), sub: tr('{n} посетителей за {period}', { n: num(d.gates.total), period }),
          html: h3(tr('Откуда пришли')) + d.gates.hosts.map((h) => barRow(h.host, h.n, max, `${h.approx ? '≈ ' : ''}${num(h.n)}`, 'cl')).join('') + fact(tr('По ссылкам агентов'), num(d.gates.agents))
            + d.gates.hosts.filter((h) => h.late && h.since).map((h) => `<p class="fa-note">${esc(tr('{host}: счётчик работает с {day}, раньше людей не считали.', { host: h.host, day: dmy(h.since) }))}</p>`).join('')
            + `<p class="fa-note">${esc(tr('До диалога доходит {p}. Часть людей пишет нам напрямую, минуя сайт, поэтому это примерная доля.', { p: gateDialog() }))}</p>` + link(tr('Открыть «Маркетинг»'), 'data-fa-go="marketing"') + fixHtml(key) };
      }
      if (key === 'dialogs') {
        const max = Math.max(...d.dialogs.byChannel.map((c) => c.n), 1);
        return { title: tr('Диалоги'), sub: dialogsSub() ? tr('Диалоги считаются с {day}.', { day: dmy(d.dialogs.since) }) : tr('{n} человек написали нам за {period}', { n: num(d.dialogs.total), period }),
          html: h3(tr('Где пишут')) + d.dialogs.byChannel.map((c) => barRow(tr(CHANNEL[c.key] || c.key), c.n, max, num(c.n), 'cl')).join('')
            + h3(tr('Чем закончилось')) + barRow(tr('Оставили заявку'), d.dialogs.withRequest, d.dialogs.base, `${num(d.dialogs.withRequest)} <em>${pct(d.dialogs.withRequest, d.dialogs.base)}</em>`, 'cl') + barRow(tr('Без заявки'), d.dialogs.without, d.dialogs.base, `${num(d.dialogs.without)} <em>${pct(d.dialogs.without, d.dialogs.base)}</em>`, 'lost')
            + (d.dialogs.had + d.dialogs.empty ? h3(tr('Не в счёт')) + barRow(tr('Заявка уже была'), d.dialogs.had, d.dialogs.base, num(d.dialogs.had), 'free') + barRow(tr('Только нажали «Старт»'), d.dialogs.empty, d.dialogs.base, num(d.dialogs.empty), 'free')
              + `<p class="fa-note">${esc(tr('Они пишут по прежней заявке или ничего не спросили, поэтому в долю не входят.'))}</p>` : '')
            + (d.dialogs.late && d.dialogs.since && !noDialogs() ? `<p class="fa-note">${esc(tr('Диалоги считаются с {day}.', { day: dmy(d.dialogs.since) }))}</p>` : '') + link(tr('Открыть диалоги без заявки'), 'data-fa-go="dialogs"') + fixHtml(key) };
      }
      if (key === 'requests') {
        const part = (name, n, kind) => barRow(tr(name), n, q.total, num(n), kind);
        return { title: tr('Заявки'), sub: tr('{n} за {period}', { n: num(q.total), period }) + (q.waitAvg !== null ? `. ${tr('Менеджер берёт заявку за {n} рабочих минут в среднем', { n: q.waitAvg })}` : ''),
          html: h3(tr('Где они сейчас')) + part('Ещё в работе', q.work, 'res') + part('Ждут выдачи', q.booked, 'cl') + part('В аренде', q.rent, 'cl') + part('Завершены', q.done, 'cl') + part('Отказались', q.lost, 'lost')
            + (q.open.length ? h3(tr('Ещё в работе')) + reqRows(q.open, (r) => [dmy(new Date(Date.parse(r.at) + 7 * 3600000).toISOString().slice(0, 10)), r.fresh ? tr('не взята') : r.by].filter(Boolean).join(', ')) : '') + fixHtml(key) };
      }
      if (key === 'bookings') {
        const chan = Object.entries(q.byChannel).sort((a, b) => b[1].reached / b[1].total - a[1].reached / a[1].total).map(([k, x]) => [tr(CHANNEL[k] || k), x.reached, x.total]);
        const why = Object.entries(q.reasons).sort((a, b) => b[1] - a[1]);
        return { title: tr('Брони'), sub: tr('До брони дошло {a} из {b} заявок, это {p}', { a: q.reached, b: q.total, p: pct(q.reached, q.total) }),
          html: (chan.length ? h3(tr('Откуда доходят до брони')) + convRows(chan) : '') + (why.length ? h3(tr('Почему отказались: {n}', { n: q.lost })) + why.map(([k, n]) => barRow(tr(REASON[k] || k), n, why[0][1], num(n), 'lost')).join('') : '')
            + (q.waiting.length ? h3(tr('Ждут выдачи: {n}', { n: q.booked })) + reqRows(q.waiting, (r) => (r.from ? tr('выдача {day}', { day: dmy(String(r.from).slice(0, 10)) }) : '')) : '') + fixHtml(key) };
      }
      if (key === 'fleet') {
        const models = d.fleet.idle.models;
        return { title: tr('Парк'), sub: tr('Свободно {n} из {total} сейчас', { n: d.fleet.free, total: d.fleet.total }),
          html: `<table class="fa-tb"><thead><tr><th></th>${['в аренде', 'в брони', 'в ремонте', 'свободно'].map((x) => `<th>${esc(tr(x))}</th>`).join('')}</tr></thead><tbody>${d.fleet.types.map((x) => `<tr><th>${esc(typeName(x.type))}</th><td>${x.rent}</td><td>${x.reserve}</td><td>${x.service}</td><td><b>${x.free}</b></td></tr>`).join('')}</tbody></table>`
            + h3(tr('Простой ≈ {sum} в день', { sum: thb(Math.round(d.fleet.idle.thb / 100) * 100) })) + `<p class="fa-note">${esc(tr('Свободная техника по цене самого длинного срока, то есть по самой низкой.'))}</p>`
            + models.slice(0, 8).map((x) => barRow(x.n > 1 ? `${x.model}\u00a0×\u00a0${x.n}` : x.model, x.thb, models[0].thb, num(x.thb), 'srv')).join('')
            + `<div class="fa-btns">${link(tr('Свободная техника в «Парке»'), 'data-fa-go="free"')}</div>` + fixHtml(key) };
      }
      if (key === 'money') {
        const rows = revRows();
        const max = Math.max(...rows.map((x) => x[1]), 1);
        const p = m.prev;
        return { title: tr('Выручка'), sub: `${thb(m.revenue)}, ${period}`,
          html: h3(tr('Какая техника заработала')) + rows.map(([n, v]) => barRow(n, v, max, `${thb(v)} <em>${pct(v, m.revenue)}</em>`)).join('')
            + fact(tr('Начато аренд'), num(d.rents.started)) + fact(tr('Закончилось аренд'), num(d.rents.ended))
            + (p ? h3(tr('Сравнение: {period}', { period: inText(p) })) + fact(tr('Выручка'), thb(p.revenue)) + fact(tr('Расходы'), thb(p.expenses)) + fact(tr('Чистый остаток'), thb(p.profit)) : '')
            + `<div class="fa-btns">${link(tr('Открыть «Финансы»'), 'data-fa-go="finance"')}</div>` + fixHtml(key)
            + (d.doubts.parts.length ? h3(tr('Из чего сомнение на {sum}', { sum: thb(d.doubts.thb) })) + d.doubts.parts.map((x) => fact(`${tr(DOUBT[x.reason] || x.reason)}: ${x.n}`, thb(x.thb))).join('') : '') };
      }
      if (key === 'safe') {
        const c = d.safe;
        return { title: tr('Чистый остаток'), sub: `${thb(m.profit)}, ${period}`,
          html: h3(tr('Как получился')) + fact(tr('Выручка'), thb(m.revenue)) + fact(tr('Расходы'), `− ${thb(m.expenses)}`) + (m.investors ? fact(tr('Доля инвесторов'), `− ${thb(m.investors)}`) : '') + `<div class="fa-sum">${fact(tr('Чистый остаток'), thb(m.profit))}</div>`
            + (m.owner < 0 ? fact(tr('Владелец взял'), thb(-m.owner)) : m.owner > 0 ? fact(tr('Владелец внёс'), thb(m.owner)) : '')
            + h3(tr('Деньги компании сейчас')) + (c.cash !== null ? fact(tr('Касса') + (c.cashDay ? ` · ${dmy(c.cashDay)}` : ''), thb(c.cash)) : '') + (c.vault !== null ? fact(tr('Сейф'), thb(c.vault)) : '') + fact(tr('Счёт компании'), thb(c.account))
            + fact(tr('Счета Алексея'), c.alexeyReady ? thb(c.alexey) : esc(tr('остатки не внесены'))) + (c.staff ? fact(tr('На руках у сотрудников'), thb(c.staff)) : '') + `<div class="fa-sum">${fact(tr('Всего'), thb(c.total))}</div>`
            + `<p class="fa-note">${esc(tr('Остаток — это заработок за период. Деньги сейчас — всё, что лежит в кассе и на счетах, вместе с залогами клиентов.'))}</p><div class="fa-btns">${link(tr('Открыть «Финансы»'), 'data-fa-go="finance"')}</div>` + fixHtml(key) };
      }
      const s = m.shops.find((x) => x.key === key);
      const max = Math.max(...s.items.map((x) => x.thb), 1);
      const extra = { service: ['Открыть «Сервис»', 'service'], logistics: ['Открыть «Логистику»', 'logistics'], staff: ['Открыть «Персонал»', 'team'] }[key];
      return { title: tr(SHOP[key]), sub: `${thb(s.thb)}, ${period}`,
        html: h3(tr('На что ушло')) + (s.items.length ? s.items.map((x) => barRow(cap(tr(ITEM[x.key] || x.key)), x.thb, max, `${thb(x.thb)}${x.count ? ` <em>${x.count} ${esc(pl(x.count, 'запись', 'записи', 'записей'))}</em>` : ''}`, 'srv')).join('') : `<p class="fa-note">${esc(tr('За этот период расходов нет.'))}</p>`)
          + (key === 'service' ? fact(tr('Техника в ремонте сейчас'), num(d.service.cars)) + fact(tr('Открытые задачи сервиса'), num(d.service.jobs)) : '')
          + `<div class="fa-btns">${extra ? link(tr(extra[0]), `data-fa-go="${extra[1]}"`) : ''}${link(tr('Открыть «Финансы»'), 'data-fa-go="finance"')}</div>` + fixHtml(key) };
    }

    /* ------------------------------------------------------------ Нажатия */

    const close = () => { const dlg = dlgEl(); if (dlg?.open) dlg.close(); };
    function onClick(event) {
      const el = event.target;
      const by = (name) => el.closest?.(`[data-fa-${name}]`);
      if (by('close')) { close(); return true; }
      if (by('back')) { ctx.back(); return true; }
      if (by('retry')) { load(true); return true; }
      const p = by('period');
      if (p) {
        const id = p.dataset.faPeriod;
        st.own = id === 'own';
        if (st.own) { ctx.rerender(); return true; }
        st.period = id;
        load();
        return true;
      }
      const v = by('view');
      if (v) {
        st.view = v.dataset.faView;
        try { localStorage.setItem(VIEW_KEY, st.view); } catch { /* память выключена — просто не запомним */ }
        ctx.rerender();
        return true;
      }
      const go = by('go');
      if (go) { close(); ctx.go(go.dataset.faGo, { period: st.data?.range }); return true; }
      const req = by('req');
      if (req) { ctx.openRequest(Number(req.dataset.faReq)); return true; }
      const block = by('block');
      if (block && st.data) { openBlock(block.dataset.faBlock); return true; }
      // Строка ⚠ или вопрос Аналитика — окно закрываем, дальше ведёт портал
      if (el.closest?.('#fa-dialog') && el.closest('[data-problem], [data-an-ovtab]')) close();
      return false;
    }
    function onKey(event) {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const g = event.target.closest?.('g[data-fa-block]');
      if (!g || !st.data) return;
      event.preventDefault();
      openBlock(g.dataset.faBlock);
    }
    function onSubmit(event) {
      const form = event.target.closest?.('[data-fa-own]');
      if (!form) return false;
      event.preventDefault();
      const [a, b] = [form.elements.from.value, form.elements.to.value].sort();
      if (!a || !b) return true;
      st.from = a;
      st.to = b;
      st.own = false;
      st.period = `r:${a}:${b}`;
      load();
      return true;
    }
    document.addEventListener('keydown', onKey);
    // Повернули телефон или сузили окно — перерисовать другим видом
    window.matchMedia(`(max-width: ${NARROW - 0.02}px)`).addEventListener?.('change', () => ctx.rerender());

    return { render, preview, paintPreview, load, onClick, onSubmit, canRefresh: () => !st.own };
  }

  window.STAFF_FACTORY = { create };
})();
