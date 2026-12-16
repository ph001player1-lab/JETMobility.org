/*
 * Вкладка «🔧 Сервис»: заявки механику.
 *   Сами ставятся: ТО (пора / скоро — по сервисной книжке), «Нужен ремонт» и «в ремонте» из «Парка»,
 *   «Подготовка к выдаче» перед бронью (если включено в «Настройках» → «🔧 ТО техники»).
 *   Остальное ставят сотрудники кнопкой «＋ Заявка механику».
 *   Этапы: Новая → Принял → В работе → Ждёт запчасти → Готово / Отменена.
 *   Ведёт механик («🔧 Сервис: меняет»); менеджер («смотрит») видит всё, ставит заявки и пишет комментарии.
 *   «Готово» — запись в сервисную книжку (пробег, что сделали) и «техника свободна».
 *   «🛒 Заказ запчастей»: машина ездит, статус не меняется. Этапы заказа: Нужно заказать → Заказано → Пришло →
 *   Установлено (запись в сервисную книжку, фото — в архив машины). Ставят механик, менеджер, владелец, админ.
 *   Сверху — список Инспектора ⑤ (inspector.js): налог и страховка, пробег, повреждения при возврате.
 *   Сам задач он не ставит: «＋ Задача» открывает уже заполненную форму, «Скрыть» убирает пункт.
 * Сервер — serviceJobs.js. Тексты — i18n (sv.*).
 */
(function () {
  'use strict';

  const STAGES = ['new', 'accepted', 'work', 'parts', 'done', 'lost'];
  const OPEN = ['new', 'accepted', 'work', 'parts'];
  const KINDS = ['maintenance', 'repair', 'prep', 'task', 'parts'];
  const ICON = { maintenance: '🛢', repair: '🔧', prep: '🧽', task: '🗂', parts: '🛒' };
  // Заказ запчастей: до 20 деталей и до 10 фото; фото сжимаем в браузере до 1600 точек
  const PARTS_ITEMS = 20;
  const PARTS_PHOTOS = 10;
  const PHOTO_PX = 1600;
  const TYPE_ICON = { scooter: '🛵', motorcycle: '🏍', car: '🚗' };
  const PRIO = { urgent: 0, high: 1, normal: 2 };
  // Закрытые старше недели — под кнопкой «показать»
  const OLD_MS = 7 * 86400000;
  // «Готово» по ТО: масло и масляный фильтр отмечены сразу
  const DEFAULT_WORKS = { maintenance: ['oil', 'oil_filter'] };
  const VIEW_KEY = 'sv_view';
  // Телефон (экран уже 700 точек): «Важное» (мини-CRM как в «Игре») или «Список»; доски нет
  const NARROW = '(max-width: 699.98px)';
  const narrow = () => { try { return window.matchMedia(NARROW).matches; } catch { return false; } };
  const TILES = ['new', 'accepted', 'work', 'parts', 'done', 'k:maintenance', 'k:repair', 'k:parts', 'all'];
  // Плитка вида «🛒 Заказы» — своя подпись (этап «Ждёт запчасти» тоже parts)
  const tileKey = (k) => (k === 'k:parts' ? 'order' : k.replace('k:', ''));
  const PARTS_STUCK_MS = 3 * 86400000;
  const PILL = { new: 'new', accepted: 'booked', work: 'work', parts: 'confirmed', done: 'done', lost: 'lost' };
  // Инспектор ⑤: группы списка и какие открыты (пробег — свёрнут: он бывает длинным)
  const IN_GROUPS = [['docs', '📄'], ['kmwarn', '⚠️'], ['damage', '🩹'], ['mileage', '📏']];
  // Право Инспектора в «Доступах», к которому относится группа
  const IN_TASK = { kmwarn: 'mileage' };
  const IN_KEY = 'sv_inspector_open';
  const inOpenSaved = () => {
    try { const v = JSON.parse(localStorage.getItem(IN_KEY) || 'null'); if (v && typeof v === 'object') return v; } catch { /* приватный режим */ }
    return { docs: true, kmwarn: true, damage: true, mileage: false };
  };

  function savedView() {
    try {
      const v = localStorage.getItem(VIEW_KEY);
      if (v === 'board' || v === 'list') return v;
    } catch { /* приватный режим */ }
    try { return window.matchMedia('(max-width: 720px)').matches ? 'list' : 'board'; } catch { return 'board'; }
  }

  function create(ctx) {
    const { api, t, esc } = ctx;
    const st = {
      data: null, failed: false, loading: false, kind: '', mine: false, view: savedView(), showOld: false,
      mode: null, id: null, busy: false, msg: null, comment: false, flash: null,
      tile: null,
      prefill: null, insp: { data: null, loading: false, busy: false, open: inOpenSaved() },
      // Заказ запчастей: фото, выбранные в окне (уже сжатые), номера строк деталей, фото заказов из архива машины
      photos: [], rows: [0], media: {}
    };
    let flashTimer = null;

    const num = (n) => new Intl.NumberFormat('en-US').format(n);
    const bkkDay = (iso) => new Date(Date.parse(iso) + 7 * 3600000).toISOString().slice(0, 10);
    const dm = (iso) => (iso ? `${String(iso).slice(8, 10)}.${String(iso).slice(5, 7)}` : '');
    const dueText = (due) => (due ? `${dm(due)}${due.length > 10 ? ` ${due.slice(11, 16)}` : ''}` : '');
    const today = () => st.data?.today || new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    const jobs = () => st.data?.jobs || [];
    const byId = (id) => jobs().find((x) => x.id === Number(id)) || null;
    const no = (x) => t('sv.no', { id: x.id });
    const stageName = (s) => t(`sv.stage.${s}`);
    // Этап заявки словами: у заказа запчастей свои названия (Нужно заказать, Заказано, Пришло, Установлено)
    const stageOf = (x) => (x.kind === 'parts' ? t(`sv.ps.${x.stage}`) : stageName(x.stage));
    const overdue = (x) => OPEN.includes(x.stage) && Boolean(x.due) && x.due.slice(0, 10) < today();
    const ago = (min) => (min >= 1440 ? t('sv.days', { n: Math.floor(min / 1440) }) : min >= 60 ? t('sv.hours', { n: Math.floor(min / 60) }) : t('sv.minutes', { n: min }));
    const errText = (err) => {
      for (const key of [`sv.err.${err?.code}`, `cr.err.${err?.code}`]) if (t(key) !== key) return t(key);
      return t('sv.err.failed');
    };

    /* ------------------------------------------------------------ Данные */

    async function load() {
      if (st.loading) return;
      st.loading = true;
      try {
        st.data = await api('/service');
        st.failed = false;
      } catch {
        if (!st.data) st.failed = true;
      } finally {
        st.loading = false;
      }
      ctx.rerender();
      afterLoad();
      loadInspector();
    }

    /** Список Инспектора ⑤ — отдельно, чтобы не задерживать заявки */
    async function loadInspector() {
      if (st.insp.loading) return;
      st.insp.loading = true;
      try {
        st.insp.data = await api('/service/inspector');
      } catch {
        /* нет списка — блок просто не показываем */
      } finally {
        st.insp.loading = false;
      }
      ctx.rerender();
    }

    /** Новых (не принятых) — значок на вкладке у механика */
    const newCount = () => (st.data?.lead ? jobs().filter((x) => x.stage === 'new').length : 0);

    function flash(text, kind = 'ok') {
      st.flash = { text, kind };
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => { st.flash = null; ctx.rerender(); }, 7000);
    }

    /* ------------------------------------------------------------ Тексты заявки */

    function titleOf(x) {
      if (x.kind === 'maintenance') return t(x.info?.level === 'due' ? 'sv.t.toDue' : 'sv.t.toSoon');
      if (x.kind === 'repair') return t(x.info?.state === 'in_repair' ? 'sv.t.inRepair' : 'sv.t.repair');
      if (x.kind === 'prep') return t('sv.t.prep', { day: dm(x.info?.pickup || x.due) });
      return x.title || '—';
    }

    function infoLine(x) {
      const i = x.info || {};
      if (x.kind === 'maintenance') {
        const parts = [];
        if (i.kmLeft !== null && i.kmLeft !== undefined) parts.push(i.kmLeft <= 0 ? t('sv.kmOver', { n: num(-i.kmLeft) }) : t('sv.kmLeft', { n: num(i.kmLeft) }));
        if (i.daysLeft !== null && i.daysLeft !== undefined) parts.push(i.daysLeft <= 0 ? t('sv.daysOver', { n: -i.daysLeft }) : t('sv.daysLeft', { n: i.daysLeft }));
        if (i.nextKm) parts.push(t('sv.nextKm', { n: num(i.nextKm) }));
        return parts.join(' · ');
      }
      if (x.kind === 'prep') return i.text || '';
      if (x.kind === 'parts') {
        const bits = [];
        if (i.orderedAt) bits.push(t('sv.pt.orderedOn', { day: dm(bkkDay(i.orderedAt)) }));
        if (i.expected && ['new', 'parts'].includes(x.stage)) bits.push(t('sv.pt.waitUntil', { day: dm(i.expected) }));
        if (i.arrivedAt) bits.push(t('sv.pt.arrivedOn', { day: dm(bkkDay(i.arrivedAt)) }));
        if (i.price) bits.push(`${num(i.price)} ฿`);
        return bits.join(' · ');
      }
      if (x.kind === 'repair' && i.src === 'ws') return t('sv.fromWs');
      if (x.kind === 'repair' && i.src === 'park') return t('sv.fromPark');
      return '';
    }

    const vehicleText = (x) => (x.plate ? `${TYPE_ICON[x.type] || '🚗'} ${esc(x.model || '')}${x.model ? ' · ' : ''}<b>${esc(x.plate)}</b>` : '');
    const statusPill = (x) => (x.vehicleStatus ? ` <span class="pill pill--${esc(x.vehicleStatus)}">${esc(t(`status.${x.vehicleStatus}`))}</span>` : '');
    const prioMark = (x) => (x.priority === 'urgent' ? ' 🔥' : x.priority === 'high' ? ' ❗' : '');
    const prioPill = (x) => (x.priority === 'urgent' ? `<span class="pill rq-pill--lost">🔥 ${esc(t('sv.p.urgent'))}</span>` : x.priority === 'high' ? `<span class="pill rq-pill--booked">❗ ${esc(t('sv.p.high'))}</span>` : '');

    /* ------------------------------------------------------------ Список и доска */

    const isMine = (x) => x.mine || x.own || (st.data?.lead && !x.toEmail && x.stage === 'new');
    function visible() {
      return jobs().filter((x) => (!st.kind || x.kind === st.kind) && (!st.mine || isMine(x)));
    }
    const isOld = (x) => !OPEN.includes(x.stage) && Date.now() - Date.parse(x.stageAt || x.createdAt) > OLD_MS;
    const order = (a, b) => (overdue(b) - overdue(a)) || (PRIO[a.priority] - PRIO[b.priority])
      || String(a.due || '9999').localeCompare(String(b.due || '9999')) || String(a.createdAt).localeCompare(String(b.createdAt));
    const closedOrder = (a, b) => String(b.stageAt || '').localeCompare(String(a.stageAt || ''));

    function mini(x) {
      const late = overdue(x);
      const info = x.kind === 'maintenance' || x.kind === 'parts' ? infoLine(x) : '';
      return `<article class="rqc svc-c svc-c--${x.stage}${x.mine ? ' svc-c--mine' : ''}${late ? ' svc-c--late' : ''}" data-sv-card="${x.id}" tabindex="0">
          <div class="rqc__top"><b>${ICON[x.kind] || ''} ${esc(no(x))}</b>${prioMark(x)}${x.due ? ` <span class="rqc__due${late ? ' is-late' : ''}">⏰ ${esc(dueText(x.due))}</span>` : ''}</div>
          <div class="rqc__who">${x.kind === 'parts' ? `<span class="svc-ps">${esc(stageOf(x))}</span> ` : ''}${esc(titleOf(x))}</div>
          ${x.plate ? `<div class="rqc__what">${vehicleText(x)}${statusPill(x)}</div>` : ''}
          ${info ? `<div class="rqc__by muted">${esc(info)}</div>` : ''}
          <div class="rqc__by muted">👤 ${esc(x.to || t('sv.nobody'))}${x.stage === 'new' ? ` · <span class="svc-wait">⏱ ${esc(ago(x.idle))}</span>` : ''}${x.notes?.some((n) => n.kind === 'comment') ? ' · 💬' : ''}</div>
        </article>`;
    }

    function board(list) {
      let hidden = 0;
      const cols = STAGES.map((s) => {
        let items = list.filter((x) => x.stage === s);
        if (!st.showOld) { const n = items.length; items = items.filter((x) => !isOld(x)); hidden += n - items.length; }
        items.sort(OPEN.includes(s) ? order : closedOrder);
        return `<section class="rqb__col svc-col--${s}">
            <h3 class="rqb__head">${esc(stageName(s))} <span class="muted">${items.length}</span></h3>
            <div class="rqb__cards">${items.map(mini).join('') || '<p class="muted rqb__empty">—</p>'}</div>
          </section>`;
      }).join('');
      return `${hidden ? `<p class="muted rqb__hint"><button type="button" class="link" data-sv-old>${esc(t('sv.showOld', { n: hidden }))}</button></p>` : ''}
        <div class="rqb svc-board">${cols}</div>`;
    }

    function listView(list) {
      const open = OPEN.map((s) => {
        const items = list.filter((x) => x.stage === s).sort(order);
        if (!items.length) return '';
        return `<section class="svc-group"><h3 class="svc-group__head">${esc(stageName(s))} <span class="muted">${items.length}</span></h3>
          <div class="svc-group__cards">${items.map(mini).join('')}</div></section>`;
      }).join('');
      const closed = list.filter((x) => !OPEN.includes(x.stage) && (st.showOld || !isOld(x))).sort(closedOrder);
      const old = st.showOld ? 0 : list.filter((x) => !OPEN.includes(x.stage) && isOld(x)).length;
      return `${open || `<div class="card empty">${esc(t('sv.noOpen'))}</div>`}
        ${closed.length ? `<details class="svc-group svc-closed"><summary class="svc-group__head">${esc(t('sv.closed'))} <span class="muted">${closed.length}</span></summary>
          <div class="svc-group__cards">${closed.map(mini).join('')}</div></details>` : ''}
        ${old ? `<p class="muted"><button type="button" class="link" data-sv-old>${esc(t('sv.showOld', { n: old }))}</button></p>` : ''}`;
    }

    /* ------------------------------------------------------------ Телефон: мини-CRM */

    const msOf = (iso) => Date.parse(iso) || 0;
    const minSince = (iso) => Math.max(0, Math.floor((Date.now() - msOf(iso)) / 60000));
    // Ждёт запчасти дольше 3 дней; у заказа запчастей — по своей дате «ждём» (overdue)
    const partsStuck = (x) => x.kind !== 'parts' && x.stage === 'parts' && Date.now() - msOf(x.stageAt) > PARTS_STUCK_MS;
    /** Цвет карточки: новые и срочные; зависли — запчасти дольше 3 дней, срок прошёл; остальное — по плану */
    function heat(x) {
      if (!OPEN.includes(x.stage)) return 'closed';
      if (x.stage === 'new' || x.priority === 'urgent') return 'now';
      if (partsStuck(x) || overdue(x)) return 'stuck';
      return 'plan';
    }
    /** Горит: срочная, подготовка к выдаче, новая ждёт час и дольше, срок прошёл */
    const hot = (x) => OPEN.includes(x.stage) && (x.priority === 'urgent' || x.kind === 'prep' || overdue(x) || (x.stage === 'new' && minSince(x.createdAt) >= 60));

    function mark(x) {
      const tag = (cls, text) => `<span class="mcrm-m${cls ? ` mcrm-m--${cls}` : ''}">${esc(text)}</span>`;
      const due = x.due ? String(x.due).slice(0, 10) : '';
      if (x.stage === 'done') return tag('', `✓ ${dm(x.stageAt)}`);
      if (x.stage === 'lost') return tag('', stageName('lost'));
      if (overdue(x)) return tag('bad', t('sv.m.late', { day: dueText(x.due) }));
      if (x.stage === 'new') return tag(minSince(x.createdAt) >= 60 ? 'bad' : '', t('sv.m.waits', { time: ago(minSince(x.createdAt)) }));
      if (x.kind === 'parts' && x.stage !== 'new') return tag(x.stage === 'work' ? 'warn' : '', stageOf(x));
      if (x.stage === 'parts') return tag(partsStuck(x) ? 'bad' : '', t('sv.m.parts', { time: ago(minSince(x.stageAt)) }));
      if (due === today()) return tag('warn', t('sv.m.today', { time: x.due.length > 10 ? x.due.slice(11, 16) : '' }).trim());
      if (x.idle >= 1440) return tag('bad', t('sv.m.idle', { time: ago(x.idle) }));
      return due ? tag('', t('sv.m.until', { day: dueText(x.due) })) : tag('', ago(x.idle));
    }

    /** Кнопки этапа на карточке — те же, что в заявке («Готово», «Запчасти» — с окном, как всегда) */
    function quick(x) {
      const a = x.actions || {};
      const b = [];
      const btn = (stage, text, primary) => `<button type="button" class="btn btn--small${primary ? ' btn--primary' : ''}" data-sv-quick="${stage}" data-sv-id="${x.id}">${esc(text)}</button>`;
      if (x.kind === 'parts') {
        if (a.parts) b.push(btn('parts', t('sv.pt.do.parts'), true));
        if (a.work && x.stage === 'parts') b.push(btn('work', t('sv.pt.do.work'), true));
        if (a.done && x.stage === 'work') b.push(btn('done', t('sv.pt.do.done'), true));
        if (b.length < 2 && OPEN.includes(x.stage)) b.push(`<button type="button" class="btn btn--small" data-sv-qcomment="${x.id}">💬 ${esc(t('sv.comment'))}</button>`);
        return b.length ? `<div class="mcrm-c__btns">${b.slice(0, 3).join('')}</div>` : '';
      }
      if (a.accept) b.push(btn('accepted', `✋ ${t('sv.accept')}`, true));
      if (a.work) b.push(btn('work', `▶ ${t(x.stage === 'parts' ? 'sv.q.resume' : 'sv.work')}`, !a.accept));
      if (a.done && x.stage === 'work') b.push(btn('done', `✔ ${t('sv.done')}`, true));
      if (a.parts && x.stage === 'work') b.push(btn('parts', `⏸ ${t('sv.q.parts')}`, false));
      if (b.length < 2 && OPEN.includes(x.stage)) b.push(`<button type="button" class="btn btn--small" data-sv-qcomment="${x.id}">💬 ${esc(t('sv.comment'))}</button>`);
      return b.length ? `<div class="mcrm-c__btns">${b.slice(0, 3).join('')}</div>` : '';
    }

    const carText = (x) => (x.plate ? `${x.model || ''}${x.model ? ' · ' : ''}${x.plate}` : '');
    const pill = (x) => `<span class="pill rq-pill rq-pill--${PILL[x.stage] || 'done'} mcrm-pill">${esc(stageOf(x))}</span>`;

    function phoneCard(x, withStage) {
      const h = heat(x);
      const car = carText(x);
      return `<article class="mcrm-c${hot(x) ? ' mcrm-c--red' : h === 'stuck' ? ' mcrm-c--amber' : ''}" data-sv-card="${x.id}" tabindex="0">
          <div class="mcrm-c__top"><b>${ICON[x.kind] || ''} ${esc(no(x))}</b>${prioMark(x)}${car ? `<span class="mcrm-c__who">${esc(car)}</span>` : ''}${withStage ? pill(x) : ''}${mark(x)}</div>
          <div class="mcrm-c__what">${esc(titleOf(x))}</div>
          <div class="mcrm-c__by muted">👤 ${esc(x.to || t('sv.nobody'))}${x.notes?.some((n) => n.kind === 'comment') ? ' · 💬' : ''}</div>
          ${quick(x)}
        </article>`;
    }

    const phoneOrder = (a, b) => (a.stage !== b.stage ? STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage) : OPEN.includes(a.stage) ? order(a, b) : closedOrder(a, b));

    function phoneView() {
      // Открытые и закрытые за неделю; «Мои» — мои, поставленные мной и новые без исполнителя
      const pool = jobs().filter((x) => (!st.mine || isMine(x)) && (OPEN.includes(x.stage) || !isOld(x)));
      const inTile = (x, k) => (k === 'all' ? true : k.startsWith('k:') ? x.kind === k.slice(2) && OPEN.includes(x.stage) : x.stage === k);
      const tile = TILES.includes(st.tile) ? st.tile : null;
      const tiles = TILES.map((k) => {
        const n = pool.filter((x) => inTile(x, k)).length;
        const cls = k === tile ? ' is-on' : k === 'new' && n ? ' is-hot' : !n ? ' is-zero' : '';
        return `<button type="button" class="mcrm-t${cls}" data-sv-tile="${k}" aria-pressed="${k === tile}"><b>${n}</b><small>${esc(t(`sv.tile.${tileKey(k)}`))}</small></button>`;
      }).join('');
      let body;
      if (tile) {
        const items = pool.filter((x) => inTile(x, tile)).sort(phoneOrder);
        const key = tileKey(tile);
        body = `<div class="mcrm-lh"><b>${esc(t(`sv.tile.${key}`))} · ${items.length}</b><small>${esc(t(`sv.sort.${['done', 'all'].includes(key) ? key : 'open'}`))}</small></div>
          ${items.map((x) => phoneCard(x, !['new', 'accepted', 'work', 'parts', 'done'].includes(tile))).join('') || `<p class="muted mcrm-empty">${esc(t('sv.tileEmpty'))}</p>`}`;
      } else {
        // Все открытые заявки одним списком (решение владельца 10.12): просроченные и срочные сверху;
        // красная карточка — взять сейчас, жёлтая — зависла
        const open = pool.filter((x) => OPEN.includes(x.stage)).sort(order);
        body = `<div class="mcrm-lh"><b>${esc(t('sv.openList'))} · ${open.length}</b><small>${esc(t('sv.sort.open'))}</small></div>
          ${open.map((x) => phoneCard(x, true)).join('') || `<p class="mcrm-calm">✅ ${esc(t('sv.noOpen'))}</p>`}`;
      }
      return `<div class="mcrm"><div class="mcrm-tiles">${tiles}</div>${body}</div>`;
    }

    function render() {
      if (st.failed) return `<div class="svc"><div class="card empty">${esc(t('sv.loadFailed'))}</div></div>`;
      if (!st.data) return `<div class="svc"><div class="card empty">${esc(t('app.loading'))}</div></div>`;
      const all = jobs();
      const openCount = (kind) => all.filter((x) => OPEN.includes(x.stage) && (!kind || x.kind === kind)).length;
      const kinds = ['', ...KINDS].filter((k) => !k || k !== 'prep' || st.data.prep || all.some((x) => x.kind === 'prep'));
      const chip = (k) => `<button type="button" class="chip" data-sv-kind="${k}" aria-pressed="${st.kind === k}">${k ? `${ICON[k]} ` : ''}${esc(t(k ? `sv.k.${k}` : 'sv.k.all'))} <span class="muted">${openCount(k)}</span></button>`;
      const late = all.filter(overdue).length;
      const newN = all.filter((x) => x.stage === 'new').length;
      const list = visible();
      const phone = narrow();
      // Телефон — только мини-CRM: плитки и компактные карточки, без «Важного» и большого списка (старые закрытые — на компьютере)
      const crm = phone;
      const views = phone
        ? ''
        : `<span class="svc-sep"></span><button type="button" class="chip" data-sv-view="list" aria-pressed="${st.view === 'list'}">☰ ${esc(t('sv.viewList'))}</button>
          <button type="button" class="chip" data-sv-view="board" aria-pressed="${st.view === 'board'}">▦ ${esc(t('sv.viewBoard'))}</button>`;
      return `<div class="svc">
        <div class="svc-head">
          <div class="svc-head__sum">${newN ? `<span class="pill pill--rent">🆕 ${esc(t('sv.newN', { n: newN }))}</span>` : ''}${late ? ` <span class="pill rq-pill--lost">⏰ ${esc(t('sv.lateN', { n: late }))}</span>` : ''}${!newN && !late ? `<span class="muted">${esc(t('sv.allGood'))}</span>` : ''}</div>
          <span class="svc-head__btns"><button type="button" class="btn btn--small" data-sv-parts-new>🛒 ${esc(t('sv.partsBtn'))}</button>
          <button type="button" class="btn btn--primary btn--small" data-sv-new>＋ ${esc(t('sv.newBtn'))}</button></span>
        </div>
        ${crm ? '' : `<div class="chips svc-kinds">${kinds.map(chip).join('')}</div>`}
        <div class="chips svc-toggles">
          <button type="button" class="chip" data-sv-mine="0" aria-pressed="${!st.mine}">${esc(t('sv.all'))}</button>
          <button type="button" class="chip" data-sv-mine="1" aria-pressed="${st.mine}" title="${esc(t(st.data.lead ? 'sv.mineHintLead' : 'sv.mineHint'))}">${esc(t('sv.mine'))}</button>
          ${views}
        </div>
        ${st.flash ? `<p class="md-status is-${st.flash.kind}" role="status">${esc(st.flash.text)}</p>` : ''}
        ${st.data.lead ? '' : `<p class="muted svc-note">${esc(t('sv.viewOnly'))}</p>`}
        ${inspector()}
        ${crm ? phoneView() : !phone && st.view === 'board' ? board(list) : listView(list)}
      </div>`;
    }

    /* ------------------------------------------------------------ Инспектор ⑤ */

    const dmy = (iso) => (iso ? `${String(iso).slice(8, 10)}.${String(iso).slice(5, 7)}.${String(iso).slice(0, 4)}` : '');
    const lang = () => (ctx.lang ? ctx.lang() : 'ru');
    const inItems = () => st.insp.data?.items || [];
    const inItem = (key) => inItems().find((x) => x.key === key) || null;
    const vLine = (x) => `<b>#${esc(x.vehicle.plate)}</b> ${esc(x.vehicle.name || '')}`;

    /** Что написать по пункту: строки под машиной */
    function inText(x) {
      if (x.kind === 'docs') {
        const doc = t(`sv.in.${x.doc}`);
        if (x.level === 'expired') return [`⚠️ ${t('sv.in.expired', { doc, date: dmy(x.until), n: -x.days })}`];
        return [x.days === 0 ? `⏰ ${t('sv.in.today', { doc })}` : t('sv.in.soon', { doc, date: dmy(x.until), n: x.days })];
      }
      if (x.kind === 'mileage') {
        const card = x.card !== null && x.card !== undefined ? t('sv.in.card', { km: num(x.card) }) : t('sv.in.cardNone');
        const when = x.cardDays !== null && x.cardDays !== undefined ? t('sv.in.cardDays', { n: x.cardDays }) : t('sv.in.cardNever');
        return [`${card} · ${when} · ${t('sv.in.used', { date: dm(x.usedDay) })}`, x.group ? `💬 ${t('sv.in.group', { date: dm(x.group.day), km: num(x.group.km) })}` : ''];
      }
      if (x.kind === 'kmwarn') {
        const p = { date: dm(x.day), km: num(x.km), card: num(x.card), n: x.days ?? '', no: x.ref };
        const by = x.by ? ` · ${x.by}` : '';
        if (x.type === 'down') return [`${x.src === 'op' ? '🧾' : '💬'} ${t(x.src === 'op' ? 'sv.in.kw.downOp' : 'sv.in.kw.downWa', p)}${by}`, t('sv.in.kw.downTip')];
        const grow = x.days ? t('sv.in.kw.days', p) : t('sv.in.kw.noHist');
        if (x.src === 'wa') return [`💬 ${t('sv.in.kw.jumpWa', p)}${by}`, `${grow} ${t('sv.in.kw.held')}`];
        return [`✍️ ${t('sv.in.kw.jumpLog', p)}${by}`, `${grow} ${t('sv.in.kw.fixTip')}`];
      }
      if (x.src === 'op') return [`${t('sv.in.dmgOp', { date: dm(x.day) })}${x.by ? ` · ${x.by}` : ''}`, ...x.texts.map((s) => `🩹 ${s}`)];
      const ai = x.ai?.[lang()] || x.ai?.en || x.ai?.ru || '';
      return [t('sv.in.dmgWa', { date: dm(x.day) }), ai ? `🤖 ${ai}` : ''];
    }

    function inRow(x) {
      const can = st.insp.data.can || {};
      const btns = [
        x.kind === 'kmwarn' && x.write && can.mileage ? `<button type="button" class="btn btn--small" data-sv-in-km="${esc(x.key)}"${st.insp.busy ? ' disabled' : ''}>${esc(t('sv.in.btn.kmAnyway', { km: num(x.write) }))}</button>` : '',
        can.task ? `<button type="button" class="btn btn--small" data-sv-in-task="${esc(x.key)}">${esc(t('sv.in.btn.task'))}</button>` : '',
        can.hide ? `<button type="button" class="btn btn--small btn--ghost" data-sv-in-hide="${esc(x.key)}"${st.insp.busy ? ' disabled' : ''}>${esc(t('sv.in.btn.hide'))}</button>` : ''
      ].join('');
      const lines = inText(x).filter(Boolean).map((l) => `<div class="muted jr-small">${esc(l)}</div>`).join('');
      const level = (x.kind === 'docs' && x.level === 'expired') || x.kind === 'kmwarn' ? ' is-late' : '';
      return `<li class="svc-in__row${level}"><div class="svc-in__what">${TYPE_ICON[x.vehicle.type] || '🚘'} ${vLine(x)}${lines}</div>
        ${btns ? `<div class="svc-in__btns">${btns}</div>` : ''}</li>`;
    }

    function inspector() {
      const d = st.insp.data;
      if (!d || !d.on) return '';
      const items = inItems();
      const head = `<div class="svc-in__head"><span class="svc-in__badge" aria-hidden="true">5</span><div><b>🔍 ${esc(t('sv.in.title'))}</b>
        <div class="muted jr-small">${esc(t('sv.in.lead'))}</div></div></div>`;
      if (!items.length) return `<section class="card svc-in svc-in--empty">${head}<p class="muted jr-small">✅ ${esc(t('sv.in.allGood'))}</p></section>`;
      const groups = IN_GROUPS.map(([kind, icon]) => {
        if (d.tasks && d.tasks[IN_TASK[kind] || kind] === false) return '';
        const list = items.filter((x) => x.kind === kind);
        const aiNote = kind === 'damage' && d.ai && !d.ai.ok ? `<p class="muted jr-small">⚠️ ${esc(t(`sv.in.ai.${d.ai.code}`) !== `sv.in.ai.${d.ai.code}` ? t(`sv.in.ai.${d.ai.code}`) : t('sv.in.ai.other'))}</p>` : '';
        if (!list.length && !aiNote) return '';
        const late = kind === 'docs' ? list.filter((x) => x.level === 'expired').length : kind === 'kmwarn' ? list.length : 0;
        return `<details class="svc-in__grp" data-sv-in-grp="${kind}"${st.insp.open[kind] ? ' open' : ''}>
          <summary>${icon} ${esc(t(`sv.in.g.${kind}`))} <span class="pill${late ? ' rq-pill--lost' : ''}">${list.length}</span></summary>
          ${kind === 'mileage' || kind === 'kmwarn' ? `<p class="muted jr-small">${esc(t(kind === 'mileage' ? 'sv.in.mileageHint' : 'sv.in.kmwarnHint'))}</p>` : ''}
          ${aiNote}
          <ul class="svc-in__list">${list.map(inRow).join('')}</ul>
        </details>`;
      }).join('');
      return `<section class="card svc-in">${head}${groups}</section>`;
    }

    /** «＋ Задача»: форма новой задачи — уже заполнена по пункту */
    function inPrefill(x) {
      const plate = x.vehicle.plate;
      const from = t('sv.in.td.from');
      if (x.kind === 'docs') {
        const late = x.level === 'expired';
        return { key: x.key, vehicleId: x.vehicle.id, title: t(`sv.in.tk.${x.doc}`, { plate }), details: `${inText(x).join('\n')}\n${from}`,
          due: late ? today() : x.until, priority: late ? 'high' : 'normal' };
      }
      if (x.kind === 'mileage') return { key: x.key, vehicleId: x.vehicle.id, title: t('sv.in.tk.km', { plate }), details: `${inText(x).filter(Boolean).join('\n')}\n${from}`, due: '', priority: 'normal' };
      if (x.kind === 'kmwarn') return { key: x.key, vehicleId: x.vehicle.id, title: t('sv.in.tk.kmwarn', { plate }), details: `${inText(x).filter(Boolean).join('\n').replace(/^(💬|🧾|✍️) /gm, '')}\n${from}`, due: '', priority: 'normal' };
      return { key: x.key, vehicleId: x.vehicle.id, title: t('sv.in.tk.damage', { plate }), details: `${inText(x).filter(Boolean).join('\n').replace(/^(🩹|🤖) /gm, '')}\n${from}`, due: '', priority: 'high' };
    }

    async function inCall(path, body, okText, fleetChanged = false) {
      if (st.insp.busy) return;
      st.insp.busy = true;
      ctx.rerender();
      try {
        const r = await api(path, { body });
        flash(okText(r));
        // Пробег в карточке поменялся — освежить «Парк»
        if (fleetChanged && ctx.onChanged) ctx.onChanged(r);
      } catch (err) {
        flash(errText(err), 'error');
      } finally {
        st.insp.busy = false;
      }
      await loadInspector();
    }

    function onInspector(event) {
      const grp = event.target.closest('[data-sv-in-grp] > summary');
      if (grp) {
        // <details> откроется сам — запомним, что открыто
        const kind = grp.parentElement.dataset.svInGrp;
        st.insp.open = { ...st.insp.open, [kind]: !grp.parentElement.open };
        try { localStorage.setItem(IN_KEY, JSON.stringify(st.insp.open)); } catch { /* приватный режим */ }
        return 'native';
      }
      const task = event.target.closest('[data-sv-in-task]');
      if (task) {
        const x = inItem(task.dataset.svInTask);
        if (x) open('new', null, inPrefill(x));
        return true;
      }
      const hide = event.target.closest('[data-sv-in-hide]');
      if (hide) {
        inCall('/service/inspector/hide', { key: hide.dataset.svInHide }, () => t('sv.in.ok.hide'));
        return true;
      }
      const km = event.target.closest('[data-sv-in-km]');
      if (km) {
        const x = inItem(km.dataset.svInKm);
        if (x?.write && window.confirm(t('sv.in.kmConfirm', { plate: x.vehicle.plate, km: num(x.write), card: num(x.vehicle.mileage ?? 0) }))) {
          inCall('/service/inspector/mileage', { items: [{ vehicleId: x.vehicle.id, km: x.write }] }, (r) => t('sv.in.ok.km', { n: (r.done || []).length }), true);
        }
        return true;
      }
      return false;
    }

    /* ------------------------------------------------------------ Карточка */

    function noteLine(n, x) {
      const [text, book] = String(n.text || '').split(/ · (?=book:)/);
      // У заказа запчастей этапы называются по-своему: «Заказано», «Пришло», «Установлено»
      const stageName = (s) => (x?.kind === 'parts' ? t(`sv.ps.${s}`) : t(`sv.stage.${s}`));
      let what;
      if (n.kind === 'comment') what = `💬 ${esc(n.text)}`;
      else if (n.kind.startsWith('stage_')) {
        const isBook = /^book:/.test(text);
        what = `→ <b>${esc(stageName(n.kind.slice(6)))}</b>${text && !isBook ? ` — ${esc(text)}` : ''}${book || isBook ? ` · 📒 ${esc(t('sv.bookSaved'))}` : ''}`;
      } else if (n.kind === 'assign') what = esc(t('sv.note.assign', { name: n.text || t('sv.nobody') }));
      else if (n.kind === 'edit') what = esc(t('sv.note.edit'));
      else if (n.kind === 'auto') what = esc(t('sv.note.auto'));
      else if (n.kind === 'auto_done' || n.kind === 'auto_lost') {
        const key = `sv.auto.${n.text}`;
        what = `→ <b>${esc(stageName(n.kind === 'auto_done' ? 'done' : 'lost'))}</b> — ${esc(t(key) !== key ? t(key) : n.text || '')}`;
      } else return '';
      return `<li><span class="muted">${esc(ctx.dateTime(n.at))} · ${esc(n.by || t('sv.portal'))}:</span> ${what}</li>`;
    }

    // Механик без почты в «Доступах» — виден в списке серым: поставить ему заявку нельзя, пока не добавят почту
    const noEmailOpts = () => (st.data.noEmail || []).map((name) => `<option value="" disabled>${esc(name)} — ${esc(t('sv.noEmail'))}</option>`).join('');

    function assignSelect(x) {
      const list = [...(st.data.mechanics || [])];
      const me = st.data.me;
      if (!list.some((m) => m.email === me) && st.data.lead) list.push({ email: me, name: t('sv.me') });
      if (x.toEmail && !list.some((m) => m.email === x.toEmail)) list.push({ email: x.toEmail, name: x.to || x.toEmail });
      const opts = [`<option value="">${esc(t('sv.nobody'))}</option>`, ...list.map((m) => `<option value="${esc(m.email)}"${x.toEmail === m.email ? ' selected' : ''}>${esc(m.name)}${m.email === me && m.name !== t('sv.me') ? ` (${esc(t('sv.me'))})` : ''}</option>`), noEmailOpts()].join('');
      return `<label class="field svc-assign">${esc(t('sv.to'))}<select data-sv-assign="${x.id}"${st.busy ? ' disabled' : ''}>${opts}</select></label>`;
    }

    function buttons(x) {
      const a = x.actions || {};
      const b = [];
      if (x.kind === 'parts') return partsButtons(x);
      if (a.accept) b.push(`<button type="button" class="btn btn--small btn--primary" data-sv-go="accepted">✋ ${esc(t('sv.accept'))}</button>`);
      if (a.work) b.push(`<button type="button" class="btn btn--small${a.accept ? '' : ' btn--primary'}" data-sv-go="work">▶ ${esc(t(x.stage === 'parts' ? 'sv.resume' : 'sv.work'))}</button>`);
      if (a.parts) b.push(`<button type="button" class="btn btn--small" data-sv-go="parts">⏸ ${esc(t('sv.parts'))}</button>`);
      if (a.done) b.push(`<button type="button" class="btn btn--small${a.accept || a.work ? '' : ' btn--primary'}" data-sv-go="done">✔ ${esc(t('sv.done'))}</button>`);
      if (a.edit) b.push(`<button type="button" class="btn btn--small" data-sv-edit>✏ ${esc(t('sv.edit'))}</button>`);
      if (!st.comment) b.push(`<button type="button" class="btn btn--small" data-sv-comment>💬 ${esc(t('sv.comment'))}</button>`);
      if (a.cancel) b.push(`<button type="button" class="btn btn--small btn--danger-text" data-sv-go="lost">✖ ${esc(t('sv.cancel'))}</button>`);
      return `<div class="req__actions rq-actions">${b.join('')}</div>${commentForm()}`;
    }

    function commentForm() {
      return st.comment ? `<form class="req-note-form" data-sv-comment-form>
          <textarea class="search" name="text" rows="2" maxlength="2000" required placeholder="${esc(t('sv.commentPh'))}"></textarea>
          <div class="req__actions"><button type="submit" class="btn btn--small btn--primary"${st.busy ? ' disabled' : ''}>${esc(t('sv.commentSave'))}</button>
          <button type="button" class="btn btn--small" data-sv-comment-cancel>${esc(t('sv.back'))}</button></div></form>` : '';
    }

    /* ------------------------------------------------------------ 🛒 Заказ запчастей */

    const partsNames = (x) => (x.info?.items || []).map((i) => `${i.name}${i.qty > 1 ? ` ×${i.qty}` : ''}`).join(', ');
    // Расход по заказу: «Ремонт и мастерская» с пометкой «Запчасти» — в «Финансах» на эту машину
    const canExpense = () => Boolean(ctx.openOp && ctx.mayExpense?.());

    function partsButtons(x) {
      const a = x.actions || {};
      const b = [];
      if (a.parts) b.push(`<button type="button" class="btn btn--small btn--primary" data-sv-go="parts">📦 ${esc(t('sv.pt.do.parts'))}</button>`);
      if (a.work) b.push(`<button type="button" class="btn btn--small${a.parts ? '' : ' btn--primary'}" data-sv-go="work">✅ ${esc(t('sv.pt.do.work'))}</button>`);
      if (a.done) b.push(`<button type="button" class="btn btn--small${a.parts || a.work ? '' : ' btn--primary'}" data-sv-go="done">🔩 ${esc(t('sv.pt.do.done'))}</button>`);
      if (x.info?.price > 0 && x.vehicleId && x.stage !== 'lost' && canExpense()) b.push(`<button type="button" class="btn btn--small" data-sv-expense>💸 ${esc(t('sv.pt.expense'))}</button>`);
      if (a.edit) b.push(`<button type="button" class="btn btn--small" data-sv-edit>✏ ${esc(t('sv.edit'))}</button>`);
      if (!st.comment) b.push(`<button type="button" class="btn btn--small" data-sv-comment>💬 ${esc(t('sv.comment'))}</button>`);
      if (a.cancel) b.push(`<button type="button" class="btn btn--small btn--danger-text" data-sv-go="lost">✖ ${esc(t('sv.pt.do.lost'))}</button>`);
      return `<div class="req__actions rq-actions">${b.join('')}</div>${commentForm()}`;
    }

    /** Ссылка на магазин — кликабельна; остальное — текстом */
    const shopHtml = (shop) => (/^https?:\/\/\S+$/i.test(shop || '') ? `<a href="${esc(shop)}" target="_blank" rel="noopener noreferrer">${esc(shop.replace(/^https?:\/\//i, '').slice(0, 60))}</a>` : esc(shop || ''));

    function partsInfo(x) {
      const i = x.info || {};
      const at = (iso) => (iso ? dm(bkkDay(iso)) : '');
      const rows = [];
      if (i.shop) rows.push(`🏪 ${shopHtml(i.shop)}`);
      if (i.price) rows.push(`💰 ${esc(num(i.price))} ฿`);
      if (i.orderedAt) rows.push(`📦 ${esc(t('sv.pt.ordered', { day: at(i.orderedAt), who: i.orderedBy || '' }))}`);
      if (i.expected && ['new', 'parts'].includes(x.stage)) rows.push(`${overdue(x) ? '⏰ ' : '📅 '}${esc(t(overdue(x) ? 'sv.pt.late' : 'sv.pt.expected', { day: dm(i.expected) }))}`);
      if (i.arrivedAt) rows.push(`✅ ${esc(t('sv.pt.arrived', { day: at(i.arrivedAt), who: i.arrivedBy || '' }))}`);
      if (i.installedAt) rows.push(`🔩 ${esc(t('sv.pt.installed', { day: at(i.installedAt), who: i.installedBy || '' }))}`);
      return rows.map((r) => `<div class="req__line${r.startsWith('⏰') ? ' rt-late' : ''}">${r}</div>`).join('');
    }

    function partsCard(x) {
      const items = (x.info?.items || []).map((i) => `<li>${esc(i.name)}${i.qty > 1 ? ` <b>×${i.qty}</b>` : ''}</li>`).join('');
      const notes = (x.notes || []).map((n) => noteLine(n, x)).filter(Boolean);
      const photos = x.info?.photos ? `<div class="svc-photos" data-sv-photos="${x.id}">${photosHtml(x)}</div>` : '';
      return `<article class="card req svc-card svc-card--parts">
          <div class="req__head">
            <span class="pill rq-pill svc-pill--${x.stage}">${esc(stageOf(x))}</span>
            <span class="pill">🛒 ${esc(t('sv.k.parts'))}</span>
            ${prioPill(x)}
            <span class="req__time">${esc(ctx.dateTime(x.createdAt))}</span>
          </div>
          ${x.plate ? `<div class="req__line">${vehicleText(x)}${statusPill(x)}</div>` : ''}
          <p class="muted svc-parts-note">${esc(t('sv.pt.rentOk'))}</p>
          <ul class="svc-items">${items}</ul>
          ${partsInfo(x)}
          ${x.details ? `<div class="req__line">${esc(x.details).replace(/\n/g, '<br>')}</div>` : ''}
          ${photos}
          <div class="req__line">👤 ${esc(x.from || '—')} → <b>${esc(x.to || t('sv.nobody'))}</b></div>
          ${x.actions?.assign ? assignSelect(x) : ''}
          ${notes.length ? `<ul class="req-notes">${notes.join('')}</ul>` : ''}
          ${buttons(x)}
        </article>`;
    }

    /** Фото заказа — из архива машины (ref «parts:<id>»); грузим один раз на открытие карточки */
    function photosHtml(x) {
      const m = st.media[x.vehicleId];
      if (!m) { loadMedia(x.vehicleId); return `<span class="muted">${esc(t('sv.pt.photosLoading'))}</span>`; }
      if (m.error) return `<span class="muted">📷 ${esc(t('sv.pt.photosN', { n: x.info.photos }))}</span>`;
      const list = (m.groups || []).filter((g) => g.ref === `parts:${x.id}`).flatMap((g) => g.photos.map((p) => ({ ...p, caption: p.caption || g.caption || '' })));
      if (!list.length) return `<span class="muted">📷 ${esc(t('sv.pt.photosN', { n: x.info.photos }))}</span>`;
      return `<div class="dc-thumbs vm-thumbs" data-zoom-group>${list.map((p) => `<figure class="dc-thumb"><img src="/api/staff/fleet/media/file?id=${Number(p.id)}" alt="" loading="lazy" data-zoom>${p.caption ? `<figcaption>${esc(p.caption)}</figcaption>` : ''}</figure>`).join('')}</div>`;
    }

    async function loadMedia(vehicleId) {
      if (!vehicleId || st.media[vehicleId]) return;
      st.media[vehicleId] = null;
      try {
        st.media[vehicleId] = { groups: (await api(`/fleet/media?vehicleId=${encodeURIComponent(vehicleId)}`)).groups || [] };
      } catch {
        st.media[vehicleId] = { error: true };
      }
      for (const el of dialogEl().querySelectorAll('[data-sv-photos]')) {
        const x = byId(el.dataset.svPhotos);
        if (x && x.vehicleId === vehicleId) el.innerHTML = photosHtml(x);
      }
    }

    /** Фото с телефона: уменьшаем до 1600 точек, JPEG — так их и хранит архив машины */
    async function shrink(file) {
      const src = window.createImageBitmap ? await createImageBitmap(file) : null;
      if (!src) throw new Error('decode');
      const k = Math.min(1, PHOTO_PX / Math.max(src.width, src.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(src.width * k));
      canvas.height = Math.max(1, Math.round(src.height * k));
      const g = canvas.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(src, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.82);
    }

    const photoPicker = () => `<div class="field svc-photo-pick"><span>📷 ${esc(t('sv.pt.photos'))}</span>
        <div class="svc-photo-prev" data-sv-photo-prev>${photoPrev()}</div>
        ${st.photos.length < PARTS_PHOTOS ? `<label class="btn btn--small svc-photo-add">＋ ${esc(t('sv.pt.addPhoto'))}<input type="file" accept="image/*" multiple hidden data-sv-photo-input></label>` : ''}
      </div>`;
    const photoPrev = () => st.photos.map((src, i) => `<span class="svc-photo-th"><img src="${src}" alt=""><button type="button" class="icon-btn icon-btn--plain" data-sv-photo-del="${i}" aria-label="${esc(t('sv.pt.photoDel'))}">×</button></span>`).join('');

    async function addPhotos(input) {
      const files = [...(input.files || [])].filter((f) => /^image\//.test(f.type)).slice(0, PARTS_PHOTOS - st.photos.length);
      input.value = '';
      for (const f of files) {
        try { st.photos.push(await shrink(f)); } catch { st.msg = { kind: 'error', text: t('sv.err.bad_photo') }; }
      }
      paint();
    }

    /** Строки деталей: имя + сколько; «＋ Ещё деталь» добавляет строку (имена полей разные — ввод не теряется) */
    const itemRow = (i, it = {}) => `<div class="svc-pi" data-sv-pi="${i}">
        <input class="search" name="pi_name_${i}" maxlength="120" placeholder="${esc(t('sv.pt.itemPh'))}" value="${esc(it.name || '')}"${i === 0 ? ' required' : ''}>
        <input class="search svc-pi__qty" name="pi_qty_${i}" type="number" min="1" max="99" inputmode="numeric" value="${esc(String(it.qty || 1))}" aria-label="${esc(t('sv.pt.qty'))}">
        ${i ? `<button type="button" class="icon-btn icon-btn--plain" data-sv-pi-del="${i}" aria-label="${esc(t('sv.pt.itemDel'))}">×</button>` : '<span></span>'}
      </div>`;

    function vehicleOptions(selected) {
      const vehicles = [...ctx.vehicles()].filter((v) => v.plate).sort((a, b) => String(a.plate).localeCompare(String(b.plate)));
      const vName = (v) => [v.clientModel || [v.brand, v.model].filter(Boolean).join(' '), v.plate].filter(Boolean).join(' · ');
      const opt = (v) => `<option value="${esc(v.id)}"${selected === v.id ? ' selected' : ''}>${esc(vName(v))}</option>`;
      const groups = ['scooter', 'motorcycle', 'car'].map((type) => {
        const list = vehicles.filter((v) => v.type === type);
        return list.length ? `<optgroup label="${esc(t(`type.${type}`))}">${list.map(opt).join('')}</optgroup>` : '';
      }).join('');
      return { count: vehicles.length, html: groups + vehicles.filter((v) => !['scooter', 'motorcycle', 'car'].includes(v.type)).map(opt).join('') };
    }

    function partsForm(x) {
      const p = x || st.prefill || {};
      const i = x?.info || {};
      const items = x ? (i.items || []) : [];
      while (st.rows.length < Math.max(1, items.length)) st.rows.push(st.rows.length);
      const v = vehicleOptions(p.vehicleId || null);
      const mech = st.data.mechanics || [];
      return `<form class="rt-form svc-parts-form" data-sv-parts-form="${x?.id || ''}">
          <p class="muted">${esc(t('sv.pt.formHint'))}</p>
          ${x ? `<p><b>${vehicleText(x)}</b></p>` : `<label class="field">${esc(t('sv.vehicle'))} *<select name="vehicleId" required><option value="">${esc(t('sv.pt.pickVehicle'))}</option>${v.html}</select></label>`}
          <div class="field"><span>${esc(t('sv.pt.items'))} *</span>
            <div class="svc-pi-list" data-sv-pi-list>${st.rows.map((n) => itemRow(n, items[n])).join('')}</div>
            ${st.rows.length < PARTS_ITEMS ? `<button type="button" class="btn btn--small" data-sv-pi-add>＋ ${esc(t('sv.pt.addItem'))}</button>` : ''}
          </div>
          <label class="field">${esc(t('sv.pt.shop'))}<input class="search" name="shop" maxlength="300" value="${esc(i.shop || '')}" placeholder="${esc(t('sv.pt.shopPh'))}"></label>
          <div class="rt-form__row">
            <label class="field">${esc(t('sv.pt.price'))}<input class="search" name="price" inputmode="numeric" maxlength="9" value="${esc(i.price ? String(i.price) : '')}"></label>
            <label class="field">${esc(t('sv.pt.expectedOn'))}<input class="search" type="date" name="expected" value="${esc(i.expected || '')}"></label>
          </div>
          ${x ? '' : `<label class="check"><input type="checkbox" name="ordered"> ${esc(t('sv.pt.alreadyOrdered'))}</label>`}
          <label class="field">${esc(t('sv.details'))}<textarea class="search" name="details" rows="2" maxlength="1000" placeholder="${esc(t('sv.pt.detailsPh'))}">${esc(x?.details || '')}</textarea></label>
          ${photoPicker()}
          ${x ? '' : `<label class="field">${esc(t('sv.to'))}<select name="assignee"><option value="">${esc(t(mech.length ? 'sv.anyMechanic' : 'sv.nobody'))}</option>${mech.map((m) => `<option value="${esc(m.email)}">${esc(m.name)}</option>`).join('')}${noEmailOpts()}</select></label>`}
          <div class="md-buttons"><button type="button" class="btn" data-sv-${x ? 'to-card' : 'close'}>${esc(t(x ? 'sv.back' : 'sv.cancelForm'))}</button>
            <button type="submit" class="btn btn--primary"${st.busy ? ' disabled' : ''}>${esc(t(x ? 'sv.save' : 'sv.pt.create'))}</button></div>
        </form>`;
    }

    /** Этапы заказа: «Заказано» — где, цена, когда ждём; «Установлено» — пробег и фото; «Отменить» — почему */
    function partsStageForm(x, stage) {
      const i = x.info || {};
      const fields = [];
      if (stage === 'parts') {
        fields.push(`<label class="field">${esc(t('sv.pt.shop'))}<input class="search" name="shop" maxlength="300" value="${esc(i.shop || '')}" placeholder="${esc(t('sv.pt.shopPh'))}"></label>
          <div class="rt-form__row">
            <label class="field">${esc(t('sv.pt.price'))}<input class="search" name="price" inputmode="numeric" maxlength="9" value="${esc(i.price ? String(i.price) : '')}"></label>
            <label class="field">${esc(t('sv.pt.expectedOn'))}<input class="search" type="date" name="expected" min="${today()}" value="${esc(i.expected && i.expected >= today() ? i.expected : '')}"></label>
          </div>`);
      }
      if (stage === 'done') {
        fields.push(`<label class="field">${esc(t('sv.km'))}<input class="search" name="km" inputmode="numeric" maxlength="9"></label>
          ${photoPicker()}
          <p class="muted">${esc(t('sv.pt.doneHint'))}</p>`);
      }
      const ph = { parts: 'sv.pt.notePhParts', done: 'sv.notePhDone', lost: 'sv.notePhLost' }[stage];
      return `<form class="rq-lost svc-stage" data-sv-pstage-form="${stage}">
          <p><b>🛒 ${esc(partsNames(x))}</b>${x.plate ? ` · ${vehicleText(x)}` : ''}</p>
          ${fields.join('')}
          <textarea class="search" name="note" rows="2" maxlength="500" placeholder="${esc(t(ph))}"></textarea>
          <div class="md-buttons"><button type="button" class="btn" data-sv-to-card>${esc(t('sv.back'))}</button>
            <button type="submit" class="btn ${stage === 'lost' ? 'btn--danger' : 'btn--primary'}"${st.busy ? ' disabled' : ''}>${esc(t(`sv.pt.do.${stage}`))}</button></div>
        </form>`;
    }

    /** Расход по заказу — в «＋ Операция» уже заполнено: машина, сумма, «Ремонт и мастерская», где купили */
    function partsExpense(x) {
      const i = x.info || {};
      ctx.openOp('expense', { vehicleId: x.vehicleId, form: { expense: { amount: i.price || '', category: 'repair', vendor: /^https?:/i.test(i.shop || '') ? '' : (i.shop || ''), note: `🛒 ${t('sv.pt.expenseNote')}: ${partsNames(x)}`.slice(0, 200) } } });
    }

    function fullCard(x) {
      if (x.kind === 'parts') return partsCard(x);
      const late = overdue(x);
      const info = infoLine(x);
      const notes = (x.notes || []).map(noteLine).filter(Boolean);
      return `<article class="card req svc-card${late ? ' req--late' : ''}">
          <div class="req__head">
            <span class="pill rq-pill svc-pill--${x.stage}">${esc(stageName(x.stage))}</span>
            <span class="pill">${ICON[x.kind] || ''} ${esc(t(`sv.k.${x.kind}`))}</span>
            ${prioPill(x)}
            <span class="req__time">${esc(ctx.dateTime(x.createdAt))}</span>
          </div>
          <div class="req__line"><b>${esc(titleOf(x))}</b></div>
          ${x.plate ? `<div class="req__line">${vehicleText(x)}${statusPill(x)}${x.repair === 'needs_repair' ? ` <span class="pill rq-pill--booked">${esc(t('sv.needsRepair'))}</span>` : ''}</div>` : ''}
          ${info ? `<div class="req__line">${{ prep: '📋 ', repair: 'ℹ️ ' }[x.kind] || '🛢 '}${esc(info)}</div>` : ''}
          ${x.details ? `<div class="req__line">${esc(x.details).replace(/\n/g, '<br>')}</div>` : ''}
          ${x.due ? `<div class="req__line${late ? ' rt-late' : ''}">⏰ ${esc(t(late ? 'sv.overdue' : 'sv.dueLine', { due: dueText(x.due) }))}</div>` : ''}
          <div class="req__line">👤 ${esc(x.auto ? t('sv.fromPortal') : x.from || '—')} → <b>${esc(x.to || t('sv.nobody'))}</b></div>
          ${x.actions?.assign ? assignSelect(x) : ''}
          ${notes.length ? `<ul class="req-notes">${notes.join('')}</ul>` : ''}
          ${buttons(x)}
        </article>`;
    }

    /* ------------------------------------------------------------ Окна */

    function dialogEl() {
      let dlg = document.getElementById('sv-dialog');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'sv-dialog';
        dlg.className = 'sheet rq-sheet svc-sheet';
        document.body.append(dlg);
        dlg.addEventListener('close', () => { st.mode = null; st.id = null; st.msg = null; st.comment = false; });
        dlg.addEventListener('click', onDialogClick);
        dlg.addEventListener('submit', onDialogSubmit);
        dlg.addEventListener('change', onDialogChange);
      }
      return dlg;
    }

    function stageForm(x, stage) {
      if (x.kind === 'parts') return partsStageForm(x, stage);
      const hasVehicle = Boolean(x.vehicleId);
      const inService = x.vehicleStatus === 'service';
      const parts = [];
      if (stage === 'work' && hasVehicle && x.vehicleStatus === 'free') {
        // В ремонт — до какого дня (обязательно, если галочка стоит): календарь, сайт и боты
        const due = x.due ? String(x.due).slice(0, 10) : '';
        parts.push(`<label class="check"><input type="checkbox" name="repair"${x.kind === 'repair' ? ' checked' : ''}> ${esc(t('sv.putRepair'))}</label>
          <label class="field">${esc(t('fs.repairUntil'))} *<input class="search" type="date" name="repairUntil" min="${today()}" value="${esc(due && due >= today() ? due : '')}"></label>
          <p class="muted">${esc(t('sv.putRepairHint'))}</p>`);
      }
      if (stage === 'done' && hasVehicle && x.kind !== 'prep') {
        const works = st.data.works || [];
        const on = DEFAULT_WORKS[x.kind] || [];
        parts.push(`<fieldset class="cr-works svc-book"><legend>📒 ${esc(t('sv.bookTitle'))}</legend>
          <label class="field">${esc(t('sv.km'))}<input class="search" name="km" inputmode="numeric" maxlength="9" placeholder="${esc(x.info?.mileage ? num(x.info.mileage) : '')}"></label>
          <div class="svc-works">${works.map((w) => `<label class="check"><input type="checkbox" name="w_${w}"${on.includes(w) ? ' checked' : ''}> ${esc(t(`cr.w.${w}`))}</label>`).join('')}</div>
          <label class="field">${esc(t('sv.other'))}<input class="search" name="other" maxlength="120"></label>
          <p class="muted">${esc(t('sv.bookHint'))}</p></fieldset>`);
      }
      if ((stage === 'done' || stage === 'lost') && hasVehicle && inService) {
        parts.push(`<label class="check"><input type="checkbox" name="free"${stage === 'done' || x.repairSet ? ' checked' : ''}> ${esc(t('sv.freeIt'))}</label>
          <p class="muted">${esc(t('sv.freeKeep'))}</p>`);
      }
      const notePh = { work: 'sv.notePhWork', parts: 'sv.notePhParts', done: 'sv.notePhDone', lost: 'sv.notePhLost' }[stage];
      const who = !x.auto && x.fromEmail && !x.own ? `<p class="muted">${esc(t('sv.tellFrom', { name: x.from }))}</p>` : '';
      return `<form class="rq-lost svc-stage" data-sv-stage-form="${stage}">
          <p><b>${esc(titleOf(x))}</b>${x.plate ? ` · ${vehicleText(x)}` : ''}</p>
          ${parts.join('')}
          <textarea class="search" name="note" rows="2" maxlength="500" placeholder="${esc(t(notePh))}"${stage === 'parts' ? ' required' : ''}></textarea>
          ${stage === 'done' || stage === 'lost' ? who : ''}
          <div class="md-buttons"><button type="button" class="btn" data-sv-to-card>${esc(t('sv.back'))}</button>
            <button type="submit" class="btn ${stage === 'lost' ? 'btn--danger' : 'btn--primary'}"${st.busy ? ' disabled' : ''}>${esc(t(`sv.do.${stage}`))}</button></div>
        </form>`;
    }

    function taskForm(x) {
      // Новая задача из списка Инспектора — поля уже заполнены (p); правка — сама задача (x)
      const p = x || st.prefill || null;
      const vehicles = [...ctx.vehicles()].filter((v) => v.plate).sort((a, b) => String(a.plate).localeCompare(String(b.plate)));
      const vName = (v) => [v.clientModel || [v.brand, v.model].filter(Boolean).join(' '), v.plate].filter(Boolean).join(' · ');
      const groups = ['scooter', 'motorcycle', 'car'].map((type) => {
        const list = vehicles.filter((v) => v.type === type);
        return list.length ? `<optgroup label="${esc(t(`type.${type}`))}">${list.map((v) => `<option value="${esc(v.id)}"${p?.vehicleId === v.id ? ' selected' : ''}>${esc(vName(v))}</option>`).join('')}</optgroup>` : '';
      }).join('');
      const others = vehicles.filter((v) => !['scooter', 'motorcycle', 'car'].includes(v.type)).map((v) => `<option value="${esc(v.id)}"${p?.vehicleId === v.id ? ' selected' : ''}>${esc(vName(v))}</option>`).join('');
      const mech = st.data.mechanics || [];
      const due = p?.due || '';
      return `<form class="rt-form" data-sv-task-form="${x?.id || ''}">
          ${vehicles.length ? `<label class="field">${esc(t('sv.vehicle'))}<select name="vehicleId"><option value="">${esc(t('sv.noVehicle'))}</option>${groups}${others}</select></label>` : ''}
          <label class="field">${esc(t('sv.title'))}<input class="search" name="title" maxlength="200" required value="${esc(p?.title || '')}" placeholder="${esc(t('sv.titlePh'))}"></label>
          <label class="field">${esc(t('sv.details'))}<textarea class="search" name="details" rows="3" maxlength="3000" placeholder="${esc(t('sv.detailsPh'))}">${esc(p?.details || '')}</textarea></label>
          <label class="field">${esc(t('sv.to'))}<select name="assignee"><option value="">${esc(t(mech.length ? 'sv.anyMechanic' : 'sv.nobody'))}</option>${mech.map((m) => `<option value="${esc(m.email)}"${x?.toEmail === m.email ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}${noEmailOpts()}</select></label>
          <div class="rt-form__row">
            <label class="field">${esc(t('sv.due'))}<input class="search" type="date" name="dueDate" value="${esc(due.slice(0, 10))}"></label>
            <label class="field">${esc(t('sv.dueTime'))}<input class="search" type="time" name="dueTime" value="${esc(due.slice(11, 16))}"></label>
            <label class="field">${esc(t('sv.priority'))}<select name="priority">${['normal', 'high', 'urgent'].map((pr) => `<option value="${pr}"${(p?.priority || 'normal') === pr ? ' selected' : ''}>${esc(t(`sv.p.${pr}`))}</option>`).join('')}</select></label>
          </div>
          <p class="muted">${esc(t('sv.notifyNote'))}</p>
          <div class="md-buttons"><button type="button" class="btn" data-sv-close>${esc(t('sv.cancelForm'))}</button>
            <button type="submit" class="btn btn--primary"${st.busy ? ' disabled' : ''}>${esc(t(x ? 'sv.save' : 'sv.create'))}</button></div>
        </form>`;
    }

    function paint() {
      const dlg = dialogEl();
      const fresh = st.mode === 'new' || st.mode === 'partsNew';
      const x = fresh ? null : byId(st.id);
      if (!fresh && !x) { if (dlg.open) dlg.close(); return; }
      const head = (title, sub) => `<div class="sheet__head"><div><div class="muted">${esc(sub || '')}</div><h2>${esc(title)}</h2></div>
        <button type="button" class="icon-btn icon-btn--plain" data-sv-close aria-label="${esc(t('sv.close'))}">×</button></div>`;
      const msg = st.msg ? `<p class="md-status is-${st.msg.kind}" role="status">${esc(st.msg.text)}</p>` : '';
      let body = '';
      if (st.mode === 'card') body = `${head(titleOf(x), `${ICON[x.kind] || ''} ${no(x)}`)}${fullCard(x)}${msg}`;
      else if (st.mode === 'partsNew' || (st.mode === 'edit' && x.kind === 'parts')) body = `${head(t(x ? 'sv.pt.editTitle' : 'sv.pt.newTitle'), x ? no(x) : '🛒')}${partsForm(x)}${msg}`;
      else if (st.mode === 'new' || st.mode === 'edit') body = `${head(t(x ? 'sv.editTitle' : 'sv.newTitle'), x ? no(x) : '')}${taskForm(x)}${msg}`;
      else if (STAGES.includes(st.mode) && x.kind === 'parts') body = `${head(t(`sv.pt.go.${st.mode}`), no(x))}${stageForm(x, st.mode)}${msg}`;
      else if (STAGES.includes(st.mode)) body = `${head(t(`sv.go.${st.mode}`), no(x))}${stageForm(x, st.mode)}${msg}`;
      // То же окно рисуем заново (ошибка, «Сохраняю…») — введённое не теряем
      const same = dlg.open && !st.fresh && st.painted === `${st.mode}:${st.id}`;
      const typed = same ? [...dlg.querySelectorAll('form [name]')].map((el) => [el.closest('form').getAttribute('class'), el.name, el.type === 'checkbox' ? el.checked : el.value]) : [];
      dlg.innerHTML = `<div class="sheet__body">${body}</div>`;
      for (const [form, name, v] of typed) {
        const el = [...dlg.querySelectorAll('form [name]')].find((x) => x.name === name && x.closest('form').getAttribute('class') === form);
        if (!el) continue;
        if (el.type === 'checkbox') el.checked = v; else if (el.type !== 'file') el.value = v;
      }
      st.painted = `${st.mode}:${st.id}`;
      st.fresh = false;
      if (!dlg.open) dlg.showModal();
    }

    function open(mode, id = null, prefill = null) {
      Object.assign(st, { mode, id: id === null ? null : Number(id), msg: null, busy: false, comment: false, prefill, fresh: true, photos: [], rows: [0] });
      paint();
    }

    /** После загрузки — открытую карточку тоже обновить (если в ней ничего не вводят) */
    function afterLoad() {
      const dlg = document.getElementById('sv-dialog');
      if (dlg?.open && st.mode === 'card' && !st.comment && !st.busy && !dlg.querySelector('textarea:focus, input:focus, select:focus')) paint();
    }

    /** Открыть заявку (из игры, из уведомления) */
    async function openCard(id) {
      if (!st.data) await load().catch(() => {});
      if (byId(id)) open('card', id);
    }

    function openNew() {
      if (!st.data) { load().then(() => open('new')).catch(() => {}); return; }
      open('new');
    }

    /** «🛒 Заказать запчасти» из карточки машины — машина уже выбрана */
    function openParts(vehicleId = null) {
      const go = () => open('partsNew', null, vehicleId ? { vehicleId } : null);
      if (!st.data) { load().then(go).catch(() => {}); return; }
      go();
    }

    /* ------------------------------------------------------------ Действия */

    async function call(path, body, { okText = null, close = false } = {}) {
      if (st.busy) return false;
      st.busy = true;
      st.msg = null;
      if (dialogEl().open) paint();
      try {
        const r = await api(path, { body });
        st.busy = false;
        st.comment = false;
        st.fresh = true;
        st.photos = [];
        if (r.job?.vehicleId && r.job.kind === 'parts') delete st.media[r.job.vehicleId];
        if (r.warn === 'status_failed') flash(t('sv.warn.status'), 'error');
        else if (r.warn === 'photos_skipped') flash(t('sv.warn.photos'), 'error');
        else if (okText) flash(okText);
        if (r.job && st.data) {
          const i = st.data.jobs.findIndex((j) => j.id === r.job.id);
          const job = { ...r.job, vehicleStatus: r.job.vehicleStatus || (i >= 0 ? st.data.jobs[i].vehicleStatus : null) };
          if (i >= 0) st.data.jobs[i] = job; else st.data.jobs.unshift(job);
        }
        if (close && dialogEl().open) dialogEl().close();
        else if (dialogEl().open) { st.mode = 'card'; st.id = r.job?.id || st.id; paint(); }
        ctx.rerender();
        // Статус техники мог поменяться — портал освежит «Парк» и эту вкладку
        if (ctx.onChanged) ctx.onChanged(r); else load();
        return true;
      } catch (err) {
        st.busy = false;
        st.msg = { kind: 'error', text: errText(err) };
        if (dialogEl().open) paint(); else flash(st.msg.text, 'error');
        return false;
      }
    }

    /** Нажали этап: без вопросов — «Принял»; «В работу» — сразу, если не про статус техники; остальное — окно */
    function go(x, stage) {
      if (x.kind === 'parts') {
        // «Пришло» — сразу; «Заказано», «Установлено», «Отменить» — окно
        if (stage === 'work') return call('/service/stage', { id: x.id, stage }, { okText: t('sv.pt.ok.work', { no: no(x) }) });
        Object.assign(st, { mode: stage, msg: null, photos: [] });
        paint();
        return null;
      }
      if (stage === 'accepted') return call('/service/stage', { id: x.id, stage }, { okText: t('sv.ok.accepted', { no: no(x) }) });
      if (stage === 'work' && !(x.vehicleId && x.vehicleStatus === 'free')) return call('/service/stage', { id: x.id, stage }, { okText: t('sv.ok.work', { no: no(x) }) });
      st.mode = stage;
      st.msg = null;
      paint();
      return null;
    }

    function onDialogClick(event) {
      const dlg = dialogEl();
      if (event.target === dlg || event.target.closest('[data-sv-close]')) { dlg.close(); return; }
      const x = byId(st.id);
      if (event.target.closest('[data-sv-to-card]')) { st.mode = 'card'; st.msg = null; paint(); return; }
      const goBtn = event.target.closest('[data-sv-go]');
      if (goBtn && x) { go(x, goBtn.dataset.svGo); return; }
      if (event.target.closest('[data-sv-edit]') && x) { Object.assign(st, { mode: 'edit', msg: null, photos: [], rows: [0] }); paint(); return; }
      if (event.target.closest('[data-sv-expense]') && x) { dlg.close(); partsExpense(x); return; }
      if (event.target.closest('[data-sv-pi-add]')) {
        const list = dlg.querySelector('[data-sv-pi-list]');
        const n = Math.max(...st.rows) + 1;
        st.rows.push(n);
        list.insertAdjacentHTML('beforeend', itemRow(n));
        list.querySelector(`[name="pi_name_${n}"]`)?.focus();
        if (st.rows.length >= PARTS_ITEMS) event.target.closest('[data-sv-pi-add]').remove();
        return;
      }
      const piDel = event.target.closest('[data-sv-pi-del]');
      if (piDel) {
        st.rows = st.rows.filter((n) => n !== Number(piDel.dataset.svPiDel));
        piDel.closest('[data-sv-pi]').remove();
        return;
      }
      const phDel = event.target.closest('[data-sv-photo-del]');
      if (phDel) { st.photos.splice(Number(phDel.dataset.svPhotoDel), 1); paint(); return; }
      if (event.target.closest('[data-sv-comment]') && x) { st.comment = true; paint(); dlg.querySelector('[data-sv-comment-form] textarea')?.focus(); return; }
      if (event.target.closest('[data-sv-comment-cancel]')) { st.comment = false; paint(); }
    }

    function onDialogChange(event) {
      const file = event.target.closest('[data-sv-photo-input]');
      if (file) { addPhotos(file); return; }
      const sel = event.target.closest('[data-sv-assign]');
      if (!sel) return;
      const x = byId(sel.dataset.svAssign);
      if (x) call('/service/assign', { id: x.id, assigneeEmail: sel.value }, { okText: t('sv.ok.assign') });
    }

    function onDialogSubmit(event) {
      const form = event.target;
      event.preventDefault();
      const x = byId(st.id);
      if (form.matches('[data-sv-comment-form]') && x) {
        const text = form.elements.text.value.trim();
        if (text) call('/service/comment', { id: x.id, text }, { okText: t('sv.ok.comment') });
        return;
      }
      if (form.matches('[data-sv-stage-form]') && x) {
        const stage = form.dataset.svStageForm;
        const e = form.elements;
        const body = { id: x.id, stage, note: e.note.value.trim() };
        if (e.repair) body.repair = e.repair.checked;
        if (e.repair?.checked) {
          if (!e.repairUntil.value) { st.msg = { kind: 'error', text: t('fs.err.repairUntil') }; paint(); e.repairUntil.focus(); return; }
          body.repairUntil = e.repairUntil.value;
        }
        if (e.free) body.free = e.free.checked;
        if (stage === 'done' && e.km) {
          const works = (st.data.works || []).filter((w) => e[`w_${w}`]?.checked);
          const km = e.km.value.replace(/[\s,.]/g, '');
          if (km && !/^\d+$/.test(km)) { st.msg = { kind: 'error', text: t('sv.err.bad_km') }; paint(); return; }
          body.record = { km: km ? Number(km) : '', works, other: e.other.value.trim() };
        }
        call('/service/stage', body, { okText: t(`sv.ok.${stage}`, { no: no(x) }), close: stage !== 'work' });
        return;
      }
      if (form.matches('[data-sv-parts-form]')) {
        const e = form.elements;
        const items = st.rows.map((n) => ({ name: (e[`pi_name_${n}`]?.value || '').trim(), qty: Number(e[`pi_qty_${n}`]?.value) || 1 })).filter((it) => it.name.length >= 2);
        if (!items.length) { st.msg = { kind: 'error', text: t('sv.err.items_required') }; paint(); return; }
        const price = e.price.value.replace(/[\s,]/g, '');
        if (price && !/^\d+$/.test(price)) { st.msg = { kind: 'error', text: t('sv.err.bad_price') }; paint(); return; }
        const body = { items, shop: e.shop.value.trim(), price, expected: e.expected.value, details: e.details.value.trim(), photos: st.photos };
        if (x) body.id = x.id;
        else Object.assign(body, { vehicleId: e.vehicleId.value, ordered: e.ordered.checked, assigneeEmail: e.assignee.value });
        if (!x && !body.vehicleId) { st.msg = { kind: 'error', text: t('sv.err.bad_vehicle') }; paint(); return; }
        call('/service/parts', body, { okText: t(x ? 'sv.ok.saved' : 'sv.pt.ok.created') });
        return;
      }
      if (form.matches('[data-sv-pstage-form]') && x) {
        const stage = form.dataset.svPstageForm;
        const e = form.elements;
        const body = { id: x.id, stage, note: e.note.value.trim() };
        if (stage === 'parts') {
          const price = e.price.value.replace(/[\s,]/g, '');
          if (price && !/^\d+$/.test(price)) { st.msg = { kind: 'error', text: t('sv.err.bad_price') }; paint(); return; }
          Object.assign(body, { shop: e.shop.value.trim(), price, expected: e.expected.value });
        }
        if (stage === 'done') {
          const km = e.km.value.replace(/[\s,.]/g, '');
          if (km && !/^\d+$/.test(km)) { st.msg = { kind: 'error', text: t('sv.err.bad_km') }; paint(); return; }
          Object.assign(body, { km: km ? Number(km) : '', photos: st.photos });
        }
        call('/service/stage', body, { okText: t(`sv.pt.ok.${stage}`, { no: no(x) }), close: stage === 'lost' });
        return;
      }
      if (form.matches('[data-sv-task-form]')) {
        const e = form.elements;
        const date = e.dueDate.value;
        const time = e.dueTime.value;
        const body = {
          title: e.title.value.trim(), details: e.details.value.trim(), priority: e.priority.value,
          assigneeEmail: e.assignee.value, vehicleId: e.vehicleId ? e.vehicleId.value : (x?.vehicleId || ''),
          due: date ? (time ? `${date}T${time}` : date) : ''
        };
        if (body.title.length < 3) { st.msg = { kind: 'error', text: t('sv.err.title_required') }; paint(); return; }
        if (x) body.id = x.id;
        // Из списка Инспектора: пункт закроется — по нему поставлена задача
        const fromInspector = !x && st.prefill?.key ? st.prefill.key : null;
        if (fromInspector) body.inspectorKey = fromInspector;
        call('/service/save', body, { okText: t(x ? 'sv.ok.saved' : 'sv.ok.created'), close: !x })
          .then((ok) => { if (ok && fromInspector) loadInspector(); });
      }
    }

    /* ------------------------------------------------------------ Вкладка */

    function onClick(event) {
      const ins = onInspector(event);
      if (ins === 'native') return false;
      if (ins) return true;
      // Телефон: кнопка этапа на карточке — как в окне заявки; «💬» — карточка с полем комментария
      const q = event.target.closest('[data-sv-quick]');
      if (q) {
        const x = byId(q.dataset.svId);
        if (x && !st.busy) { st.id = x.id; st.comment = false; go(x, q.dataset.svQuick); }
        return true;
      }
      const qc = event.target.closest('[data-sv-qcomment]');
      if (qc) {
        open('card', qc.dataset.svQcomment);
        st.comment = true;
        paint();
        dialogEl().querySelector('[data-sv-comment-form] textarea')?.focus();
        return true;
      }
      const tileBtn = event.target.closest('[data-sv-tile]');
      if (tileBtn) { st.tile = st.tile === tileBtn.dataset.svTile ? null : tileBtn.dataset.svTile; ctx.rerender(); return true; }
      const card = event.target.closest('[data-sv-card]');
      if (card) { open('card', card.dataset.svCard); return true; }
      if (event.target.closest('[data-sv-new]')) { open('new'); return true; }
      if (event.target.closest('[data-sv-parts-new]')) { open('partsNew'); return true; }
      const kind = event.target.closest('[data-sv-kind]');
      if (kind) { st.kind = kind.dataset.svKind; ctx.rerender(); return true; }
      const mine = event.target.closest('[data-sv-mine]');
      if (mine) { st.mine = mine.dataset.svMine === '1'; ctx.rerender(); return true; }
      const view = event.target.closest('[data-sv-view]');
      if (view) {
        st.view = view.dataset.svView;
        try { localStorage.setItem(VIEW_KEY, st.view); } catch { /* приватный режим */ }
        ctx.rerender();
        return true;
      }
      if (event.target.closest('[data-sv-old]')) { st.showOld = true; ctx.rerender(); return true; }
      return false;
    }

    function onKey(event) {
      const card = event.key === 'Enter' && event.target.closest?.('[data-sv-card]');
      if (card) { open('card', card.dataset.svCard); return true; }
      return false;
    }

    return { load, render, onClick, onKey, newCount, openCard, openNew, openParts, hasData: () => Boolean(st.data) };
  }

  window.STAFF_SERVICE = { create };
})();
