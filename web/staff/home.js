/* Вкладка «🏠 Мой день» — свой рабочий экран сотрудника (решение владельца, вариант А).
 *
 * То же, что рабочее место роли в «Игре», только обычным экраном портала и без карты: данные — те же
 * (сервер: GET /api/staff/home → server/src/gameDesk.js homeDesk), поэтому цифры в Игре и здесь совпадают.
 *  • менеджер — новая заявка сверху («💬 Переписка» и «✋ Беру»), входящие, задачи на сегодня, план на 2 дня,
 *    «Ответ клиенту», «Брони и аренды сегодня», заявки по этапам («Мои / Все»), кнопки операций;
 *  • механик — заявки сервиса по этапам («👁 Посмотреть» и «✋ Принял»), техника в сервисе, скоро ТО, возвраты на осмотр;
 *  • курьер — «🏠 Мой маршрут»: выдачи и возвраты по времени с адресом («👁 Посмотреть» и «🔑 Выдать» / «↩️ Принять»), что на завтра, деньги на руках.
 * Смен («на смене с …») и перерыва здесь нет — решение владельца: смены видны только в Игре.
 * У владельца и админа своего экрана нет («Обзор»), у финансиста и маркетолога — свои вкладки.
 */
(function () {
  'use strict';

  const MINE_KEY = 'jr_home_mine';
  const CRM_TILES = ['new', 'work', 'b2b', 'booked', 'confirmed', 'rent', 'done', 'lost', 'all'];
  const CRM_OPEN = ['new', 'work', 'b2b', 'booked', 'confirmed', 'rent'];
  const JOB_TILES = ['new', 'accepted', 'work', 'parts', 'done', 'all'];
  const JOB_OPEN = ['new', 'accepted', 'work', 'parts'];
  const JOB_ICON = { maintenance: '🛢', repair: '🔧', prep: '🧽', task: '🗂', parts: '🛒' };
  const JOB_PRIO = { urgent: 0, high: 1, normal: 2 };
  // Новая заявка ждёт дольше — красным (менеджеру — 15 минут, механику — час)
  const REQ_HOT_MIN = 15;
  const JOB_HOT_MIN = 60;
  const DAY_MS = 86400000;

  function create(ctx) {
    const { api, t, esc } = ctx;
    const store = {
      get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
      set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* приватный режим — без запоминания */ } }
    };
    const st = { data: null, failed: false, loading: false, crmTile: null, jobTile: null, mine: store.get(MINE_KEY) === '1', hidden: new Set() };

    async function load(fresh = false) {
      if (st.loading && !fresh) return;
      st.loading = true;
      // Ответ последнего запроса главнее: свежий (после «Беру» или ответа в переписке) не перетрёт старый
      const seq = (st.seq = (st.seq || 0) + 1);
      try {
        const data = await api(`/home?lang=${ctx.lang()}${fresh ? '&fresh=1' : ''}`);
        if (seq !== st.seq) return;
        st.data = data;
        st.failed = false;
      } catch (err) {
        if (err.status === 401) throw err;
        if (seq !== st.seq) return;
        st.failed = !st.data;
      } finally {
        if (seq === st.seq) st.loading = false;
      }
      ctx.rerender();
    }

    /* ---------------------------------------------------------- Помощники */

    const CH = { get whatsapp() { return window.ChLogo ? window.ChLogo.wa(15) : 'WA'; }, get telegram() { return window.ChLogo ? window.ChLogo.tg(15) : 'TG'; }, site: '📞', agent: '🤝' };
    const chIcon = (ch) => CH[ch] || '📨';
    const num = (n) => Number(n || 0).toLocaleString(ctx.locale(), { maximumFractionDigits: 0 });
    const money = (n) => `${num(n)} ฿`;
    const hh = (iso) => (iso ? new Date(iso).toLocaleTimeString(ctx.locale(), { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' }) : '');
    const dayOf = (v) => String(v || '').slice(0, 10);
    const dm = (v) => {
      const d = dayOf(v);
      return /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T12:00:00+07:00`).toLocaleDateString(ctx.locale(), { day: 'numeric', month: 'short', timeZone: 'Asia/Bangkok' }) : '';
    };
    const weekday = (d) => new Date(`${d}T12:00:00+07:00`).toLocaleDateString(ctx.locale(), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Bangkok' });
    const todayLong = () => new Date().toLocaleDateString(ctx.locale(), { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Bangkok' });
    const age = (min) => {
      if (min === null || min === undefined) return '—';
      const m = Math.max(0, Math.round(min));
      if (m < 60) return t('home.age.m', { n: m });
      if (m < 24 * 60) return t('home.age.h', { h: Math.floor(m / 60), m: m % 60 });
      return t('home.age.d', { n: Math.floor(m / 1440) });
    };
    const car = (x) => [x.model, x.plate].filter(Boolean).join(' · ');
    const dates = (from, to) => (from ? `${dm(from)}${to ? ` – ${dm(to)}` : ''}` : '');
    const kindWord = (x) => t(x.kind === 'pickup' ? 'home.pickup' : 'home.return');
    const timeOf = (x) => (x.place?.time ? x.place.time : x.allDay ? t('home.allDay') : hh(x.at));
    const role = () => st.data?.role || null;

    /* -------------------------------------------------------------- Экран */

    function render() {
      if (st.failed) return `<p class="empty">${esc(t('app.loadFailed'))}</p>`;
      const d = st.data;
      if (!d) return `<p class="empty">${esc(t('app.loading'))}</p>`;
      const p = d.panel || {};
      const body = p.kind === 'manager' ? managerBody(d) : p.kind === 'service' ? serviceBody(d) : p.kind === 'delivery' ? deliveryBody(d) : '';
      return `<div class="hm hm--${esc(p.kind || '')}">${head(d)}${banner(d)}${actions()}${gauges(d)}${inbox(d)}${body}</div>`;
    }

    function head(d) {
      const title = d.role === 'delivery' ? t('home.titleRoute') : t('home.title');
      const wallet = (d.money || []).map((m) => `<span class="hm-money"><span>${esc(t(m.k === 'walletDep' ? 'home.walletDep' : 'home.walletOp'))}</span><b>${esc(money(m.v))}</b></span>`).join('');
      const preview = d.viewAs ? `<p class="muted jr-small">👁 ${esc(t('home.preview'))}</p>` : '';
      return `<section class="card hm-head">
        <div class="hm-head__top"><h2>🏠 ${esc(title)}</h2><button type="button" class="btn btn--small" data-hm-refresh aria-label="${esc(t('home.refresh'))}">↻</button></div>
        <p class="muted">${esc(todayLong())}${d.me?.name ? ` · ${esc(d.me.name)}` : ''}</p>
        ${wallet ? `<div class="hm-wallet">${wallet}</div>` : ''}${preview}
      </section>`;
    }

    /**
     * Новая заявка: сначала посмотреть, потом брать. Менеджеру — «💬 Переписка» (окно переписки в портале:
     * ответил клиенту — заявка его сама, закрыл без ответа — висит в новых) и «✋ Беру».
     * Механику — «👁 Посмотреть» (карточка заявки сервиса) и «✋ Принял».
     */
    function reqBtns(x, canTake) {
      return `<button type="button" class="btn btn--small btn--primary" data-hm-chat="${x.id}">💬 ${esc(t('req.chat'))}</button>`
        + (canTake ? `<button type="button" class="btn btn--small" data-hm-take="${x.id}">✋ ${esc(t('home.take'))}</button>` : '');
    }
    function jobBtns(x, canTake) {
      // Заказ запчастей не «берут»: его заказывают — только «👁 Посмотреть»
      if (x.kind === 'parts') canTake = false;
      return `<button type="button" class="btn btn--small btn--primary" data-hm-job="${x.id}">👁 ${esc(t('home.view'))}</button>`
        + (canTake ? `<button type="button" class="btn btn--small" data-hm-jtake="${x.id}">✋ ${esc(t('home.accept'))}</button>` : '');
    }

    /* Новая заявка — крупной плашкой сверху (менеджеру); механику — новая заявка сервиса */
    function banner(d) {
      const p = d.panel || {};
      if (p.kind === 'manager' && p.crm) {
        const list = p.crm.items.filter((x) => x.stage === 'new' && !st.hidden.has(`r${x.id}`)).sort((a, b) => b.age - a.age);
        if (!list.length) return '';
        const x = list[0], late = x.age >= REQ_HOT_MIN;
        const what = x.q ? `💬 ${t('home.question')}` : x.what || t('home.noModel');
        const sub = [x.client, late ? t('home.nobodyTook') : t('home.waitsManager'), list.length > 1 ? t('home.moreNew', { n: list.length - 1 }) : ''].filter(Boolean).join(' · ');
        return `<section class="card hm-alert${late ? ' is-late' : ''}">
          <span class="hm-alert__ic">${chIcon(x.ch)}</span>
          <button type="button" class="hm-alert__tx" data-hm-req="${x.id}"><b>${late ? `⏰ ${esc(t('home.waits', { age: age(x.age) }))}` : `🔔 ${esc(t('home.newRequest'))}`} <span>№${x.id}</span></b>
            <span>${esc(what)}${x.from ? ` · ${esc(dates(x.from, x.to))}` : ''}</span><small>${esc(sub)}</small></button>
          <span class="hm-alert__bt">${reqBtns(x, p.crm.canTake)}</span>
          <button type="button" class="hm-alert__x" data-hm-hide="r${x.id}" aria-label="${esc(t('home.hide'))}">✕</button>
        </section>`;
      }
      if (p.kind === 'service' && p.jobs?.lead) {
        const list = p.jobs.items.filter((x) => x.stage === 'new' && (x.mine || !x.by) && !st.hidden.has(`j${x.id}`))
          .sort((a, b) => (b.overdue - a.overdue) || (JOB_PRIO[a.priority] - JOB_PRIO[b.priority]) || (b.age - a.age));
        if (!list.length) return '';
        const x = list[0], late = x.age >= JOB_HOT_MIN || x.overdue;
        return `<section class="card hm-alert hm-alert--job${late ? ' is-late' : ''}">
          <span class="hm-alert__ic">${JOB_ICON[x.kind] || '🔧'}</span>
          <button type="button" class="hm-alert__tx" data-hm-job="${x.id}"><b>${late ? `⏰ ${esc(t('home.waits', { age: age(x.age) }))}` : `🔔 ${esc(t('home.newJob'))}`} <span>${esc(t('home.jobNo', { id: x.id }))}</span></b>
            <span>${prio(x)}${esc(jobTitle(x))}${x.plate ? ` · ${esc(car(x))}` : ''}</span>${list.length > 1 ? `<small>${esc(t('home.moreNew', { n: list.length - 1 }))}</small>` : ''}</button>
          <span class="hm-alert__bt">${jobBtns(x, true)}</span>
          <button type="button" class="hm-alert__x" data-hm-hide="j${x.id}" aria-label="${esc(t('home.hide'))}">✕</button>
        </section>`;
      }
      return '';
    }

    /* Кнопки рабочего места — только то, что можно этому сотруднику (как в Игре) */
    const ACTIONS = {
      manager: [['op', 'booking', '📅', 'home.a.booking'], ['op', 'issue', '🔑', 'home.a.issue'], ['op', 'return', '↩️', 'home.a.return'], ['op', 'extend', '⏩', 'home.a.extend'],
        ['tab', 'requests', '📨', 'home.a.requests'], ['tab', 'fleet', '🅿️', 'home.a.fleet']],
      service: [['tab', 'service', '🔧', 'home.a.service'], ['op', 'service', '🛠', 'home.a.serviceOp'], ['op', 'expense', '🧾', 'home.a.expense'], ['tab', 'fleet', '🅿️', 'home.a.fleet']],
      delivery: [['op', 'issue', '🔑', 'home.a.issued'], ['op', 'return', '↩️', 'home.a.returned'], ['op', 'income', '💵', 'home.a.income'], ['tab', 'docs', '📄', 'home.a.docs']]
    };
    function actions() {
      if (st.data?.viewAs) return '';
      const list = (ACTIONS[role()] || []).filter(([type, id]) => (type === 'op' ? ctx.mayOp(id) : ctx.hasTab(id)));
      if (!list.length) return '';
      return `<div class="hm-actions">${list.map(([type, id, icon, key]) => `<button type="button" class="btn btn--small" data-hm-act="${type}:${id}">${icon} ${esc(t(key))}</button>`).join('')}${ctx.inventoryButton?.() || ''}</div>`;
    }

    function gauges(d) {
      const tiles = [];
      const tile = (value, label, sub = '', cls = '') => tiles.push(`<li class="${cls}"><b>${esc(String(value))}</b><span>${esc(label)}</span>${sub ? `<small>${esc(sub)}</small>` : ''}</li>`);
      for (const g of d.gauges || []) {
        if (g.k === 'answer') tile(g.v === null ? '—' : age(g.v), t('home.g.answer'), t('home.g.answerGoal'), g.v !== null && g.v > 10 ? 'is-bad' : '');
        else if (g.k === 'bookedToday') tile(`${g.v} · ${g.rent ?? 0}`, t('home.g.booked'), t('home.g.bookedSub', { b: g.v, r: g.rent ?? 0 }));
        else if (g.k === 'lamps') { tile(g.errors, t('home.g.errors'), '', g.errors ? 'is-bad' : ''); tile(g.overdue, t('home.g.overdue'), '', g.overdue ? 'is-bad' : ''); }
        else if (g.k === 'onLine') tile(`${g.v} / ${g.of}`, t('home.g.onLine'));
        else if (g.k === 'inRepair') tile(g.v, t('home.g.inRepair'));
        else if (g.k === 'needsRepair') tile(g.v, t('home.g.needsRepair'), '', g.v ? 'is-bad' : '');
        else if (g.k === 'serviceSoon') tile(g.v, t('home.g.serviceSoon'));
        else if (g.k === 'route') tile(`${g.v} / ${g.of}`, t('home.g.route'));
      }
      return tiles.length ? `<ul class="tm-stats hm-gauges">${tiles.join('')}</ul>` : '';
    }

    /* ------------------------------------------------------------ Входящие */

    function inboxLine(x) {
      if (x.kind === 'error') {
        if (x.code === 'overdue') return ['❗', t('home.in.overdue'), car(x), true];
        if (x.code === 'service_due') return ['🛠', t('home.in.serviceDue'), car(x), false];
        return [x.level === 'error' ? '❗' : '⚠️', x.title || '', x.detail || '', x.level === 'error'];
      }
      if (x.kind === 'request') {
        const head = `${t(x.question ? 'home.in.question' : 'home.in.request', { id: x.id })}`;
        return ['📨', head, [x.what || t('home.noModel'), dates(x.from, x.to), t('home.waits', { age: age(x.age) })].filter(Boolean).join(' · '), x.urgent];
      }
      if (x.kind === 'check') return ['🔍', t('home.in.check'), car(x), true];
      if (x.kind === 'task') return ['🗂', x.title || '', [x.from ? t('home.in.from', { name: x.from }) : '', x.due ? t('home.in.due', { day: dm(x.due) }) : ''].filter(Boolean).join(' · '), x.urgent];
      if (x.kind === 'pickup') return ['🔑', `${timeOf(x)} · ${kindWord(x)}`, [car(x), x.client].filter(Boolean).join(' · '), false];
      if (x.kind === 'return' && x.late) return ['↩️', t('home.in.lateReturn', { age: age(x.lateMin) }), [t('home.in.wasAt', { time: hh(x.at) }), car(x), x.client].filter(Boolean).join(' · '), true];
      if (x.kind === 'return') return ['↩️', `${timeOf(x)} · ${kindWord(x)}`, [car(x), x.client].filter(Boolean).join(' · '), false];
      if (x.kind === 'repair') return ['🔧', t('home.in.repair'), car(x), false];
      // Дата выдачи прошла, брони нет: клиент не пришёл — отказ; пришёл или перенёс — внести бронь
      // Взял заявку и молчит: клиенту ни слова после того, как взяли (своя — «вы ещё не написали»)
      if (x.kind === 'silent') {
        const head = x.by ? t('home.in.silentBy', { id: x.id, name: x.by }) : t(x.question ? 'home.in.silentQ' : 'home.in.silent', { id: x.id });
        return ['⏰', head, [x.what || t('home.noModel'), dates(x.from, x.to), t('home.in.silentFor', { age: age(x.minutes) })].filter(Boolean).join(' · '), true];
      }
      // ⛔ Вариант заняли: последнюю машину модели на даты заявки забронировали — предложить клиенту другое
      if (x.kind === 'snatched') {
        const by = [x.by?.no ? `${t(`rq.sn.kind.${x.by.kind === 'rent' ? 'rent' : 'booking'}`)}-${String(x.by.no).padStart(4, '0')}` : '', x.by?.name ? `(${x.by.name})` : ''].filter(Boolean).join(' ');
        return ['⛔', t('home.in.snatched', { id: x.id }), [x.what, dates(x.from, x.to), by ? t('home.in.snatchedBy', { by }) : '',
          x.bot ? t('home.in.snatchedBot') : x.alts ? t('home.in.snatchedAlts', { n: x.alts }) : t('home.in.snatchedNone')].filter(Boolean).join(' · '), true];
      }
      // Бронь перенесена из Автопроката: уточнить у клиента место и шлемы (сами клиенту не пишем)
      if (x.kind === 'ws_ask') {
        return ['❓', t('home.in.wsAsk'), [car(x), dates(x.from, x.to), x.client, (x.ask || []).map((a) => t(`wsi.ask.${a}`)).join(', ')].filter(Boolean).join(' · '), true];
      }
      // По вторникам и пятницам — пройти по салону и цеху и сфотографировать номера (inventory.js)
      if (x.kind === 'inventory') return ['📋', t(x.going ? 'home.in.stockGoing' : 'home.in.stock'), x.going && x.by ? t('home.in.stockBy', { name: x.by }) : x.last ? t('home.in.stockLast', { day: dm(x.last) }) : t('home.in.stockFirst'), false];
      return ['•', x.title || '', x.detail || '', false];
    }
    function inbox(d) {
      const list = d.inbox || [];
      const rows = list.map((x, i) => {
        const [icon, title, sub, hot] = inboxLine(x);
        const take = x.kind === 'request' ? `<span class="hm-bt">${reqBtns(x, x.take)}</span>`
          : x.kind === 'silent' ? `<span class="hm-bt">${reqBtns(x, false)}</span>`
          : x.kind === 'snatched' ? `<span class="hm-bt"><button type="button" class="btn btn--small btn--primary" data-hm-in="${i}">👁 ${esc(t('home.view'))}</button></span>`
          : '';
        return `<li class="hm-in${hot ? ' is-hot' : ''}${take ? ' has-bt' : ''}"><button type="button" class="hm-in__main" data-hm-in="${i}"><span class="hm-in__ic">${icon}</span><span><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span></button>${take}</li>`;
      }).join('');
      return `<section class="card hm-sec"><h3>📥 ${esc(t('home.inbox'))}${list.length ? ` <span class="hm-n">${list.length}</span>` : ''}</h3>
        ${rows ? `<ul class="hm-list">${rows}</ul>` : `<p class="muted">✓ ${esc(t('home.inboxEmpty'))}</p>`}</section>`;
    }

    /* Строка выдачи или возврата: время, что, техника, клиент; у курьера — куда ехать */
    /**
     * Строка плана. С acts (сегодняшний маршрут курьера, план менеджера на сегодня) — две кнопки:
     * «👁 Посмотреть» (карточка брони или аренды) и «🔑 Выдать» / «↩️ Принять» (та же форма, что
     * кнопка в карточке). Кнопки действия нет, если уже сделано или прав нет.
     */
    function planRow(x, key, { place = false, acts = false } = {}) {
      // Адрес из отчёта группы — часто ссылка на карту: она отдельной кнопкой, а не длинной строкой
      const map = place && /^https?:\/\/\S+$/i.test(x.place?.address || '') ? x.place.address : '';
      const where = place && x.place ? [x.place.delivery ? `🚚 ${map ? t('home.delivery') : x.place.address || t('home.deliveryNoAddr')}` : `🏢 ${t('home.inOffice')}`,
        x.place.delivery && x.kind === 'pickup' && x.who ? `👤 ${x.who.join(', ') || t('home.task.nobody')}` : ''].filter(Boolean).join(' · ') : '';
      const kind = x.kind === 'pickup' ? 'issue' : 'return';
      const doIt = acts && !x.done && x.dealCard?.id && ctx.mayOp(kind)
        ? `<button type="button" class="btn btn--small" data-hm-deal="${esc(key)}" data-hm-do="${kind}">${kind === 'issue' ? `🔑 ${esc(t('home.doIssue'))}` : `↩️ ${esc(t('home.doReturn'))}`}</button>` : '';
      const go = map ? `<a class="btn btn--small" href="${esc(map)}" target="_blank" rel="noopener">📍 ${esc(t('home.task.map'))}</a>` : '';
      const btns = (!acts || x.done || !x.dealCard?.id) && go ? `<span class="hm-bt">${go}</span>` : acts && !x.done && x.dealCard?.id ? `<span class="hm-bt"><button type="button" class="btn btn--small btn--primary" data-hm-plan="${esc(key)}">👁 ${esc(t('home.view'))}</button>${doIt}${go}</span>` : '';
      return `<li class="hm-plan${x.done ? ' is-done' : ''}${x.late ? ' is-hot' : ''}${btns ? ' has-bt' : ''}"><button type="button" class="hm-plan__main" data-hm-plan="${esc(key)}">
        <time>${esc(timeOf(x))}</time><span>${x.kind === 'pickup' ? '🔑' : '↩️'} ${esc(kindWord(x))} ·<b>${esc(car(x))}</b>${x.client ? ` · ${esc(x.client)}` : ''}${x.done ? ' ✓' : ''}
        ${where ? `<small>${esc(where)}</small>` : ''}</span></button>${btns}</li>`;
    }
    function planList(items, prefix, empty, opts) {
      return items.length ? `<ul class="hm-list">${items.map((x, i) => planRow(x, `${prefix}:${i}`, opts)).join('')}</ul>` : `<p class="muted">${esc(empty)}</p>`;
    }

    /* ------------------------------------------------------------ Менеджер */

    function managerBody(d) {
      const p = d.panel;
      const done = p.today.filter((x) => x.done).length;
      const ahead = (d.gauges || []).find((g) => g.k === 'ahead');
      const aheadHtml = ahead ? `<section class="card hm-sec"><h3>📅 ${esc(t('home.ahead'))}</h3><div class="hm-ahead">${ahead.days.map((day, di) => `<div>
          <h4>${esc(t(di ? 'home.dayAfter' : 'home.tomorrow'))} <small>${esc(weekday(day.day))} · 🔑 ${day.items.filter((x) => x.kind === 'pickup').length} ↩ ${day.items.filter((x) => x.kind === 'return').length}</small></h4>
          ${planList(day.items, `a${di}`, t('home.nothingPlanned'))}</div>`).join('')}</div></section>` : '';
      return `<div class="hm-cols">
        <div class="hm-col">${crmBlock(p.crm)}</div>
        <div class="hm-col">
          <section class="card hm-sec"><h3>📋 ${esc(t('home.today'))}${p.today.length ? ` <small>${esc(t('home.doneOf', { done, n: p.today.length }))}</small>` : ''}</h3>
            ${planList(p.today, 'today', t('home.todayEmpty'), { acts: true })}</section>
          ${aheadHtml}
        </div></div>`;
    }

    function crmBlock(c) {
      if (!c) return '';
      const since = Date.parse(c.since?.week || 0);
      const mineOn = st.mine && c.mineToggle;
      const pool = c.items.filter((x) => (!mineOn || x.mine || x.stage === 'new')
        && (CRM_OPEN.includes(x.stage) || (x.closed && Date.parse(x.closed) >= since)));
      const counts = { all: pool.length };
      for (const k of CRM_TILES) if (k !== 'all') counts[k] = pool.filter((x) => x.stage === k).length;
      const tile = CRM_TILES.includes(st.crmTile) ? st.crmTile : counts.new ? 'new' : 'work';
      const list = pool.filter((x) => tile === 'all' || x.stage === tile)
        .sort((a, b) => (tile === 'done' || tile === 'lost' ? Date.parse(b.closed || 0) - Date.parse(a.closed || 0) : tile === 'new' ? b.age - a.age : b.idle - a.idle));
      const tiles = CRM_TILES.map((k) => `<button type="button" class="hm-tile${counts[k] ? ' has' : ''}${k === 'new' && counts.new ? ' is-hot' : ''}" data-hm-crm="${k}" aria-pressed="${k === tile}">
        <b>${counts[k]}</b><small>${esc(t(k === 'all' ? 'home.all' : `rq.stage.${k}`))}</small></button>`).join('');
      const toggle = c.mineToggle ? `<span class="hm-seg"><button type="button" data-hm-mine="1" aria-pressed="${mineOn}">${esc(t('home.mine'))}</button><button type="button" data-hm-mine="0" aria-pressed="${!mineOn}">${esc(t('home.all'))}</button></span>` : '';
      const rows = list.map((x) => {
        const hot = x.stage === 'new' && x.age >= REQ_HOT_MIN;
        const mark = x.stage === 'new' ? t('home.waits', { age: age(x.age) })
          : x.stage === 'rent' && x.end ? t('home.until', { day: dm(x.end) })
            : x.stage === 'done' || x.stage === 'lost' ? dm(x.closed) : t('home.idle', { age: age(x.idle) });
        const take = x.stage === 'new' ? `<span class="hm-bt">${reqBtns(x, c.canTake)}</span>` : '';
        return `<li class="hm-card${hot ? ' is-hot' : ''}${take ? ' has-bt' : ''}"><button type="button" class="hm-card__main" data-hm-req="${x.id}">
          <span class="hm-card__top"><span class="hm-ch">${chIcon(x.ch)}</span><b>№${x.id}</b>${tile === 'all' ? `<span class="pill pill--taken">${esc(t(`rq.stage.${x.stage}`))}</span>` : ''}<small class="hm-card__mark">${esc(mark)}</small></span>
          <span>${x.q ? `💬 ${esc(t('home.question'))}` : esc(x.what || t('home.noModel'))}${x.from ? ` · ${esc(dates(x.from, x.to))}` : ''}</span>
          ${x.client || x.by ? `<small>${esc([x.client, x.by ? `👤 ${x.by}` : ''].filter(Boolean).join(' · '))}</small>` : ''}</button>${take}</li>`;
      }).join('');
      return `<section class="card hm-sec hm-crm"><div class="hm-crm__bar"><h3>📨 ${esc(t('home.requests'))}</h3>${toggle}</div>
        <div class="hm-tiles">${tiles}</div>
        ${rows ? `<ul class="hm-list">${rows}</ul>` : `<p class="muted">${esc(t('home.noRequests'))}</p>`}</section>`;
    }

    /* ------------------------------------------------------------- Механик */

    const prio = (x) => (x.priority === 'urgent' ? '🔥 ' : x.priority === 'high' ? '❗ ' : '');
    function jobTitle(x) {
      if (x.kind === 'maintenance') return t(x.info?.level === 'due' ? 'sv.t.toDue' : 'sv.t.toSoon');
      if (x.kind === 'repair') return t(x.info?.state === 'in_repair' ? 'sv.t.inRepair' : 'sv.t.repair');
      if (x.kind === 'prep') return t('sv.t.prep', { day: dm(x.info?.pickup || x.due) });
      return x.title || '—';
    }
    function serviceBody(d) {
      const p = d.panel;
      const repairs = p.repairs.map((r) => `<li class="hm-row" data-hm-plate="${esc(r.plate)}">${r.needs ? '⚠️' : '🔧'} <b>${esc(car(r))}</b>
        <span class="pill ${r.needs ? 'pill--warn' : 'pill--service'}">${esc(t(r.needs ? 'home.needsRepair' : 'home.inRepair'))}</span>${r.since ? ` <small>${esc(t('home.since', { day: dm(r.since) }))}</small>` : ''}</li>`).join('');
      const to = p.maintenance.map((m) => `<li class="hm-row" data-hm-plate="${esc(m.plate)}">🛢 <b>${esc(car(m))}</b> <small>${esc([m.kmLeft !== null ? (m.kmLeft <= 0 ? t('home.toNow') : t('home.toKm', { n: num(m.kmLeft) })) : '', m.date ? dm(m.date) : ''].filter(Boolean).join(' · '))}</small></li>`).join('');
      return `<div class="hm-cols">
        <div class="hm-col">${jobsBlock(p.jobs, p.canOpen)}</div>
        <div class="hm-col">
          <section class="card hm-sec"><h3>🔧 ${esc(t('home.inService'))}</h3>${repairs ? `<ul class="hm-list hm-rows">${repairs}</ul>` : `<p class="muted">${esc(t('home.allOk'))}</p>`}</section>
          <section class="card hm-sec"><h3>🛢 ${esc(t('home.toSoon'))}</h3>${to ? `<ul class="hm-list hm-rows">${to}</ul>` : `<p class="muted">${esc(t('home.toNone'))}</p>`}</section>
          <section class="card hm-sec"><h3>↩️ ${esc(t('home.returnsCheck'))}</h3>${planList(p.returns, 'ret', t('home.noReturns'))}</section>
        </div></div>`;
    }
    function jobsBlock(c, canOpen) {
      if (!c) return `<section class="card hm-sec"><p class="muted">${esc(t('app.loadFailed'))}</p></section>`;
      const mineOn = st.mine && c.mineToggle;
      const pool = c.items.filter((x) => x.stage !== 'lost' && (!mineOn || x.mine || (x.stage === 'new' && !x.by)));
      const counts = { all: pool.length };
      for (const k of JOB_TILES) if (k !== 'all') counts[k] = pool.filter((x) => x.stage === k).length;
      const tile = JOB_TILES.includes(st.jobTile) ? st.jobTile : counts.new ? 'new' : counts.work ? 'work' : counts.accepted || !counts.parts ? 'accepted' : 'parts';
      const list = pool.filter((x) => tile === 'all' || x.stage === tile)
        .sort((a, b) => (tile === 'done' ? Date.parse(b.closed || 0) - Date.parse(a.closed || 0) : (b.overdue - a.overdue) || (JOB_PRIO[a.priority] - JOB_PRIO[b.priority]) || (b.age - a.age)));
      const tiles = JOB_TILES.map((k) => `<button type="button" class="hm-tile${counts[k] ? ' has' : ''}${k === 'new' && counts.new ? ' is-hot' : ''}" data-hm-jtile="${k}" aria-pressed="${k === tile}">
        <b>${counts[k]}</b><small>${esc(t(k === 'all' ? 'home.all' : `sv.stage.${k}`))}</small></button>`).join('');
      const toggle = c.mineToggle ? `<span class="hm-seg"><button type="button" data-hm-mine="1" aria-pressed="${mineOn}">${esc(t('home.mine'))}</button><button type="button" data-hm-mine="0" aria-pressed="${!mineOn}">${esc(t('home.all'))}</button></span>` : '';
      const rows = list.map((x) => {
        const hot = x.overdue || (x.stage === 'new' && x.age >= JOB_HOT_MIN) || x.priority === 'urgent';
        const due = dayOf(x.due);
        const mark = x.stage === 'done' ? `✓ ${dm(x.closed)}` : x.overdue ? t('home.dueWas', { day: dm(due) }) : x.stage === 'new' ? t('home.waits', { age: age(x.age) }) : due ? t('home.until', { day: dm(due) }) : t('home.idle', { age: age(x.idle) });
        const take = x.stage === 'new' ? `<span class="hm-bt">${jobBtns(x, c.lead)}</span>` : '';
        return `<li class="hm-card${hot ? ' is-hot' : ''}${take ? ' has-bt' : ''}"><button type="button" class="hm-card__main" data-hm-job="${x.id}">
          <span class="hm-card__top"><span class="hm-ch">${JOB_ICON[x.kind] || '🗂'}</span><b>${esc(t('home.jobNo', { id: x.id }))}</b>${tile === 'all' ? `<span class="pill pill--taken">${esc(t(`${x.kind === 'parts' ? 'sv.ps' : 'sv.stage'}.${x.stage}`))}</span>` : ''}<small class="hm-card__mark">${esc(mark)}</small></span>
          <span>${prio(x)}${esc(jobTitle(x))}${x.plate ? ` · ${esc(car(x))}` : ''}</span>${x.by ? `<small>👤 ${esc(x.by)}</small>` : ''}</button>${take}</li>`;
      }).join('');
      const open = canOpen ? `<button type="button" class="btn btn--small" data-hm-act="tab:service">↗ ${esc(t('home.a.service'))}</button>` : '';
      return `<section class="card hm-sec hm-crm"><div class="hm-crm__bar"><h3>🔧 ${esc(t('home.jobs'))}</h3>${toggle}${open}</div>
        <div class="hm-tiles hm-tiles--jobs">${tiles}</div>
        ${rows ? `<ul class="hm-list">${rows}</ul>` : `<p class="muted">${esc(t('home.noJobs'))}</p>`}</section>`;
    }

    /* -------------------------------------------------------------- Курьер */

    function deliveryBody(d) {
      const p = d.panel;
      const done = p.route.filter((x) => x.done).length;
      const tomorrow = p.tomorrow || [];
      const day = new Date(Date.now() + 7 * 3600000 + DAY_MS).toISOString().slice(0, 10);
      return `<div class="hm-cols">
        <div class="hm-col">${tasksBlock(p.tasks || [], d.viewAs)}<section class="card hm-sec"><h3>🛵 ${esc(t('home.route'))}${p.route.length ? ` <small>${esc(t('home.doneOf', { done, n: p.route.length }))}</small>` : ''}</h3>
          ${planList(p.route, 'route', t('home.todayEmpty'), { place: true, acts: true })}</section></div>
        <div class="hm-col"><section class="card hm-sec"><h3>📅 ${esc(t('home.tomorrow'))} <small>${esc(weekday(day))}</small></h3>
          ${planList(tomorrow, 'tmr', t('home.nothingPlanned'), { place: true })}</section></div>
      </div>`;
    }

    /**
     * Задания из рабочей группы «To pick up / To change» с @курьером: время, машина, где, что взять и вернуть.
     * Закрываются сами, когда в группе или в портале отмечен возврат (замена). Владелец и админ видят, кому поручено
     */
    function tasksBlock(tasks, viewAs) {
      if (!tasks.length) return '';
      const link = (s) => (/^https?:\/\//i.test(s) ? `<a href="${esc(s)}" target="_blank" rel="noopener">📍 ${esc(t('home.task.map'))}</a>` : `📍 ${esc(s)}`);
      const rows = tasks.map((x) => {
        // Замена по брони-комбо: день замены из брони, а не из сообщения группы
        const dm = x.combo && x.day ? `${x.day.slice(8, 10)}.${x.day.slice(5, 7)}` : '';
        const what = x.combo ? `🔀 ${t('home.task.combo', { day: dm })}` : x.task === 'change' ? `🔁 ${t('home.task.change')}` : `🛵 ${t('home.task.pickup')}`;
        const cars = x.task === 'change' && x.plateTo ? `${car(x)} → ${car({ model: x.modelTo, plate: x.plateTo })}` : car(x);
        const who = viewAs ? (x.nobody ? t('home.task.nobody') : x.assignees.join(', ')) : x.nobody ? t('home.task.nobody') : '';
        const extra = [
          ...x.money.map((m) => `<li>💵 ${esc(m)}</li>`),
          x.helmets !== null ? `<li>⛑ ${esc(t('home.task.helmets', { n: x.helmets }))}</li>` : '',
          x.contact ? `<li>☎ ${esc(x.contact)}</li>` : '',
          ...x.notes.map((n) => `<li>${esc(n)}</li>`),
          `<li class="muted">${esc(x.combo ? t('home.task.comboFrom', { who: x.author }) : t('home.task.from', { who: x.author, at: hh(x.ts) }))}</li>`
        ].join('');
        return `<li class="hm-task"><details><summary>
          <time>${esc(x.at || x.time || dm || '—')}</time><span><b>${esc(what)}</b><span>${esc(cars)}${who ? ` <small class="pill">${esc(who)}</small>` : ''}</span>
          ${x.location ? `<small>${link(x.location)}</small>` : ''}</span></summary>
          <ul class="hm-task__more">${extra}</ul></details></li>`;
      }).join('');
      return `<section class="card hm-sec"><h3>📲 ${esc(t('home.task.title'))} <small>${tasks.length}</small></h3>
        <p class="muted jr-small">${esc(t('home.task.tip'))}</p><ul class="hm-list">${rows}</ul></section>`;
    }

    /* ------------------------------------------------------------- Нажатия */

    function planItem(key) {
      const p = st.data?.panel || {};
      const [list, i] = String(key).split(':');
      const n = Number(i);
      if (list === 'today') return p.today?.[n];
      if (list === 'route') return p.route?.[n];
      if (list === 'tmr') return p.tomorrow?.[n];
      if (list === 'ret') return p.returns?.[n];
      if (list === 'a0' || list === 'a1') return (st.data.gauges || []).find((g) => g.k === 'ahead')?.days[Number(list[1])]?.items[n];
      return null;
    }
    function openPlan(x) {
      if (!x) return;
      if (x.dealCard?.id) ctx.openDeal(x.dealCard.id);
      else if (x.plate) ctx.openVehicle(x.plate);
    }
    function openInbox(x) {
      if (!x) return;
      if (x.kind === 'request' || x.kind === 'silent' || x.kind === 'snatched') return ctx.openRequest(x.id);
      if (x.kind === 'task') return ctx.setTab('requests');
      if (x.kind === 'inventory') return ctx.openInventory();
      if (x.kind === 'error' && x.target) return ctx.openTarget(x.target);
      if ((x.kind === 'pickup' || x.kind === 'return') && x.dealCard?.id) return ctx.openDeal(x.dealCard.id);
      if (x.kind === 'ws_ask' && x.opId && ctx.openOpsCard) return ctx.openOpsCard(x.opId);
      if (x.plate) return ctx.openVehicle(x.plate);
      return null;
    }
    async function busy(btn, fn, failKey) {
      const was = btn.textContent;
      btn.disabled = true;
      btn.textContent = '…';
      try {
        await fn();
        await load(true);
      } catch (err) {
        btn.disabled = false;
        btn.textContent = t(err.code === 'already_taken' || err.code === 'not_allowed' ? 'home.alreadyTaken' : failKey);
        setTimeout(() => { btn.textContent = was; }, 2500);
      }
    }

    function onClick(event) {
      const el = (sel) => event.target.closest(sel);
      let b;
      if ((b = el('[data-hm-refresh]'))) { load(); return true; }
      if ((b = el('[data-hm-take]'))) { busy(b, () => ctx.takeRequest(Number(b.dataset.hmTake)), 'home.failed'); return true; }
      if ((b = el('[data-hm-jtake]'))) { busy(b, () => ctx.serviceStage(Number(b.dataset.hmJtake), 'accepted'), 'home.failed'); return true; }
      if ((b = el('[data-hm-hide]'))) { st.hidden.add(b.dataset.hmHide); ctx.rerender(); return true; }
      if ((b = el('[data-hm-chat]'))) { ctx.openChat(Number(b.dataset.hmChat)); return true; }
      if ((b = el('[data-hm-do]'))) { const x = planItem(b.dataset.hmDeal); if (x?.dealCard?.id) ctx.dealAct(x.dealCard.id, b.dataset.hmDo); return true; }
      if ((b = el('[data-hm-req]'))) { ctx.openRequest(Number(b.dataset.hmReq)); return true; }
      if ((b = el('[data-hm-job]'))) { ctx.openServiceJob(Number(b.dataset.hmJob)); return true; }
      if ((b = el('[data-hm-crm]'))) { st.crmTile = b.dataset.hmCrm; ctx.rerender(); return true; }
      if ((b = el('[data-hm-jtile]'))) { st.jobTile = b.dataset.hmJtile; ctx.rerender(); return true; }
      if ((b = el('[data-hm-mine]'))) { st.mine = b.dataset.hmMine === '1'; store.set(MINE_KEY, st.mine ? '1' : '0'); ctx.rerender(); return true; }
      if ((b = el('[data-hm-in]'))) { openInbox(st.data?.inbox?.[Number(b.dataset.hmIn)]); return true; }
      if ((b = el('[data-hm-plan]'))) { openPlan(planItem(b.dataset.hmPlan)); return true; }
      if ((b = el('[data-hm-plate]'))) { ctx.openVehicle(b.dataset.hmPlate); return true; }
      if ((b = el('[data-hm-act]'))) {
        const [type, id] = b.dataset.hmAct.split(':');
        if (type === 'tab') ctx.setTab(id);
        else if (id === 'issue') ctx.newContract();
        else ctx.openOp(id);
        return true;
      }
      return false;
    }

    return { load, render, onClick, hasData: () => Boolean(st.data) };
  }

  window.STAFF_HOME = { create };
})();
