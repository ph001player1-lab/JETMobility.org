/*
 * Вкладка «Схема» (владелец и админ): весь проект как карта метро.
 * Станции — части системы, линии — потоки: клиенты Telegram и WhatsApp,
 * вызовы ИИ, сотрудники, деньги, внешние сервисы. Рамка — наш сервер.
 *
 * Цифры — только замеры сервера (GET /api/staff/scheme): вызовы, ошибки и
 * время за час / день / неделю. Красная станция — были ошибки, жёлтая —
 * отвечает медленно. Толщина линии — сколько прошло за срок. По линии бегут
 * точки — новые вызовы с прошлой загрузки, по одной на каждый (не больше 12
 * за раз). Нет замера — прочерк, ничего не угадываем. Тексты — i18n (sch.*).
 */
(function () {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const VIEW = '0 0 1576 1126';
  const REFRESH_MS = 15000;
  const RANGES = ['hour', 'day', 'week'];
  const RANGE_KEY = 'jr_scheme_range';
  const MAX_DOTS = 12;
  const DOT_SPEED = 420; // px схемы в секунду

  const C = { tg: '#2AABEE', wa: '#25D366', ai: '#8b5cf6', st: '#f97316', fin: '#14b8a6', ext: '#9ca3af' };

  // Медленно (жёлтая станция): среднее время дольше, мс. Обработка входящих
  // сообщений и наблюдатель включают ответ ИИ — им можно дольше.
  function slowLimit(key) {
    if (/^(ai\.|tg\.in\.|wa\.in\.|obs\.)/.test(key)) return 30000;
    if (key === 'stt') return 20000;
    if (key === 'ws') return 10000;
    if (['backup', 'mail', 'morning'].includes(key)) return 60000;
    // Отчёты: сбор цифр и разбор переписки ИИ
    if (key === 'reports') return 120000;
    if (/^(tg\.out|wa\.out|wa\.call|push)/.test(key)) return 5000;
    return 2000;
  }

  const TG_ALL = ['tg.in.client', 'tg.in.group', 'tg.out.client', 'tg.out.group', 'tg.out'];
  const WA_ALL = ['wa.in.client', 'wa.in.group', 'wa.in.manual', 'wa.out.client', 'wa.out.group', 'wa.call'];

  /*
   * Станции. pos — где подпись (t сверху, b снизу, l слева, r справа);
   * hub — пересадка (прямоугольник), link — связь (квадрат), small — маленькая
   * (цвет линии); box — высокая пересадка [x, y, w, h]. keys — счётчики
   * сервера; fact — что ещё показать из фактов; tabs — куда ведут кнопки.
   */
  const S = {
    tgc: { x: 90, y: 230, pos: 't', keys: ['tg.in.client', 'tg.out.client'], tabs: ['bots', 'requests'] },
    tg: { x: 210, y: 270, pos: 't', sub: true, keys: TG_ALL, fact: 'telegram', tabs: ['bots'] },
    tgg: { x: 90, y: 310, pos: 'b', sub: true, keys: ['tg.in.group', 'tg.out.group'], fact: 'tgGroup', tabs: ['requests'] },
    stf: { x: 90, y: 470, pos: 't', sub: true, keys: ['caddy.staff'], tabs: ['access'] },
    vis: { x: 90, y: 590, pos: 't', keys: ['caddy.site'] },
    wac: { x: 90, y: 700, pos: 't', keys: ['wa.in.client', 'wa.out.client'], tabs: ['bots', 'requests'] },
    waw: { x: 210, y: 740, pos: 't', sub: true, link: true, fact: 'wabot', tabs: ['bots'] },
    wagr: { x: 90, y: 780, pos: 'b', sub: true, keys: ['wa.in.group', 'wa.out.group'], tabs: ['requests'] },
    ws: { x: 90, y: 920, pos: 't', keys: ['ws'], fact: 'ws', tabs: ['fleet'] },
    gh: { x: 90, y: 1030, pos: 't', sub: true, fact: 'code', tabs: ['server'] },
    wabot: { x: 380, y: 740, pos: 'b', sub: true, keys: WA_ALL, fact: 'wabot', tabs: ['bots'] },
    bot: { x: 680, y: 330, hub: true, keys: ['tg.in.client', 'tg.in.group', 'wa.in.client', 'wa.in.group', 'wa.in.manual'], tabs: ['bots', 'requests'] },
    portal: { x: 880, y: 470, hub: true, keys: ['portal.api'], tabs: ['server'] },
    db: { x: 860, y: 760, hub: true, fact: 'db', tabs: ['settings', 'server'] },
    fin: { x: 1060, y: 520, hub: true, keys: ['ai.fin'], tabs: ['finance'] },
    ai: { x: 900, y: 90, hub: true, keys: ['ai.bot', 'ai.portal', 'ai.tr', 'ai.fin'], tabs: ['settings'] },
    stt: { x: 780, y: 240, pos: 'r', sub: true, keys: ['stt'], tabs: ['bots'] },
    site: { x: 760, y: 590, pos: 'r', sub: true, keys: ['site.page', 'site.api'] },
    morn: { x: 525, y: 284, pos: 'b', small: C.st, keys: ['morning', 'reports'] },
    aibot: { x: 680, y: 240, pos: 'l', small: C.ai, keys: ['ai.bot'], tabs: ['bots'] },
    aiport: { x: 950, y: 390, pos: 'l', small: C.ai, keys: ['ai.portal'] },
    // Переводчик переписки: сообщения клиентов — на язык сотрудника, ответы — на язык клиента
    tr: { x: 950, y: 300, pos: 'l', sub: true, keys: ['ai.tr'], tabs: ['bots'] },
    aifin: { x: 1130, y: 180, pos: 'l', small: C.ai, two: true, keys: ['ai.fin'], tabs: ['finance'] },
    jour: { x: 1100, y: 280, pos: 'l', keys: ['obs.msg', 'obs.media'], tabs: ['journal'] },
    finbot: { x: 1080, y: 620, pos: 'b', sub: true, keys: ['obs.fin'], tabs: ['finance'] },
    wweb1: { x: 1350, y: 280, pos: 't', sub: true, link: true, fact: 'observer', tabs: ['journal'] },
    wag: { x: 1450, y: 280, pos: 'b', sub: true, keys: ['obs.msg', 'obs.media'], tabs: ['journal'] },
    wweb2: { x: 1350, y: 620, pos: 'b', sub: true, link: true, fact: 'observerFin', tabs: ['finance'] },
    acc: { x: 1450, y: 620, pos: 't', keys: ['obs.fin'], tabs: ['finance'] },
    push: { x: 1100, y: 860, pos: 'b', sub: true, keys: ['push'] },
    phones: { x: 1450, y: 860, pos: 't', sub: true, keys: ['push'] },
    bak: { x: 820, y: 1000, pos: 'l', keys: ['backup'], fact: 'backup', tabs: ['settings'] },
    mail: { x: 1450, y: 1000, pos: 't', sub: true, keys: ['mail'], fact: 'mail', tabs: ['settings'] },
    rec: { x: 380, y: 920, pos: 'b', keys: ['ws'], fact: 'ws', tabs: ['fleet'] },
    upd: { x: 380, y: 1030, pos: 'r', sub: true, fact: 'started', tabs: ['server'] },
    caddy: { box: [320, 240, 140, 380], keys: ['caddy.bot', 'caddy.staff', 'caddy.site'], tabs: ['server'] },
    obs: { box: [1150, 250, 120, 400], keys: ['obs.msg', 'obs.media', 'obs.fin'], fact: 'observer', tabs: ['journal', 'bots'] }
  };
  const P = (k) => [S[k].x, S[k].y];

  /*
   * Линии. keys — вызовы по ходу линии (точки бегут от начала к концу),
   * back — обратно (ответы клиентам и в группы). w — толщина на рисунке.
   */
  const L = [
    { c: C.tg, keys: ['tg.in.client'], back: ['tg.out.client'], pts: [P('tgc'), [130, 230], [170, 270], P('tg'), [620, 270], P('bot'), [680, 700], [740, 760], [840, 760]] },
    { c: C.st, keys: ['tg.in.group'], back: ['tg.out.group'], pts: [P('tgg'), [130, 310], [170, 270], [210, 284], [614, 284], [670, 340]] },
    { c: C.wa, keys: ['wa.in.client'], back: ['wa.out.client'], pts: [P('wac'), [130, 700], [170, 740], P('waw'), P('wabot'), [480, 740], [620, 600], [620, 340]] },
    { c: C.wa, keys: ['wa.in.client'], pts: [[694, 330], [694, 694], [746, 746], [840, 746]] },
    { c: C.st, keys: ['wa.in.group'], back: ['wa.out.group'], pts: [P('wagr'), [130, 780], [170, 740], [210, 754], [486, 754], [634, 606], [634, 340]] },
    { c: C.st, keys: ['portal.api'], pts: [P('stf'), [880, 470], [930, 470], [930, 760]] },
    { c: C.ext, keys: ['caddy.site'], pts: [P('vis'), P('site'), [760, 700], [800, 740]] },
    { c: C.ext, keys: ['stt'], pts: [P('stt'), [716, 304]] },
    { c: C.ai, keys: ['ai.bot'], pts: [P('bot'), [680, 200], [790, 90], P('ai')] },
    { c: C.ai, keys: ['ai.portal', 'ai.tr'], pts: [P('portal'), [950, 470], [950, 200], [860, 110]] },
    { c: C.ai, keys: ['ai.fin'], pts: [P('ai'), [1130, 90], [1130, 520]] },
    { c: C.fin, keys: ['obs.msg'], pts: [P('wag'), [1160, 280], P('jour'), [1100, 520]] },
    { c: C.fin, keys: ['obs.fin'], pts: [P('acc'), [1160, 620], P('finbot'), [1080, 520]] },
    { c: C.fin, keys: ['ai.fin'], pts: [[1000, 520], [1000, 700], [940, 760]] },
    { c: C.st, keys: ['push'], pts: [[900, 760], [900, 860], P('phones')] },
    // Сотрудники пишут в рабочую группу WhatsApp со своих телефонов (её читает наблюдатель)
    { c: C.st, keys: ['obs.msg', 'obs.media'], pts: [P('phones'), [1530, 860], [1530, 280], P('wag')] },
    { c: C.ext, keys: ['ws'], pts: [P('ws'), P('rec'), [700, 920], [780, 840], [780, 760]] },
    { c: C.ext, keys: ['backup', 'mail'], pts: [[820, 760], P('bak'), P('mail')] },
    { c: C.ext, keys: [], dash: '14 9', pts: [P('gh'), P('upd')] }
  ];

  /*
   * Расчёты по данным сервера — общие для вкладки «Схема» и «города модулей» в игре.
   * st — { data, range }: данные GET /api/staff/scheme и выбранный срок.
   */
  function model(ctx, st) {
    const { t, tn, esc, dateTime } = ctx;
    const num = (n) => new Intl.NumberFormat(window.STAFF_LOCALE || 'en-GB').format(n);

    /** Сумма счётчиков станции за срок: вызовы, ошибки, худшее среднее время, последняя ошибка */
    function stationSum(keys) {
      const stations = st.data?.stations || {};
      const out = { calls: 0, errors: 0, slow: false, lastError: null, measured: false };
      for (const key of keys || []) {
        const s = stations[key];
        if (!s) continue;
        out.measured = true;
        out.calls += s.calls;
        out.errors += s.errors;
        if (s.avgMs != null && s.avgMs > slowLimit(key)) out.slow = true;
        if (s.lastError && (!out.lastError || s.lastError.at > out.lastError.at)) out.lastError = { ...s.lastError, key };
      }
      return out;
    }

    /** Связь с WhatsApp (бот или наблюдатель): ok / down / off / nogroup */
    function linkState(fact) {
      const links = st.data?.facts?.links;
      if (!links) return null;
      if (fact === 'wabot') {
        const w = links.wabot;
        return !w.configured ? 'off' : w.connected ? 'ok' : 'down';
      }
      if (fact === 'observer' || fact === 'observerFin') {
        const o = links.observer;
        if (!o.configured) return 'off';
        if (!o.connected) return 'down';
        return fact === 'observerFin' && !o.finance ? 'nogroup' : 'ok';
      }
      return null;
    }

    /** Состояние станции: err (ошибки за срок или нет связи), slow, off (не настроено), ok */
    function stateOf(id) {
      const s = S[id];
      const sum = stationSum(s.keys);
      const link = s.link ? linkState(s.fact) : null;
      const links = st.data?.facts?.links;
      if (sum.errors > 0 || link === 'down') return 'err';
      if (sum.slow) return 'slow';
      if (link === 'off' || link === 'nogroup') return 'off';
      if (links && ((s.fact === 'telegram' && !links.telegram.enabled) || (s.fact === 'tgGroup' && !links.telegram.group)
        || (s.fact === 'mail' && !links.mail) || (s.fact === 'ws' && !links.ws.enabled))) return 'off';
      return 'ok';
    }

    const fmtMs = (ms) => (ms == null ? '—' : ms >= 10000 ? t('sch.sec', { n: num(Math.round(ms / 1000)) }) : t('sch.ms', { n: num(ms) }));
    const pct = (v) => (v == null ? '—' : `${Math.round(v)}%`);
    const size = (bytes) => (bytes == null ? '—' : bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} ${t('srv.u.GB')}` : `${(bytes / 1024 ** 2).toFixed(1)} ${t('srv.u.MB')}`);

    /** Строка счётчика под именем станции */
    function counterText(id) {
      const s = S[id];
      const facts = st.data?.facts;
      if (!st.data) return '—';
      if (s.link) return t(`sch.link.${linkState(s.fact) || 'off'}`);
      if (!s.keys) {
        if (s.fact === 'db') {
          const b = facts.lastBackup;
          return t('sch.fact.dbLine', { size: size(facts.dbBytes), date: b ? dateTime(b.at) : t('sch.fact.backupNo') });
        }
        if (s.fact === 'code') return t('sch.fact.versionLine', { v: facts.version?.commit || '—' });
        if (s.fact === 'started') return t('sch.fact.startedLine', { date: dateTime(facts.startedAt) });
        return '—';
      }
      const sum = stationSum(s.keys);
      if (!sum.calls) return sum.lastError ? t('sch.lastErrAt', { date: dateTime(sum.lastError.at) }) : t('sch.noCalls');
      return sum.errors ? `${tn('sch.calls', sum.calls)} · ${tn('sch.errors', sum.errors)}` : tn('sch.calls', sum.calls);
    }

    /** Факты станции без счётчиков (связь, версия, база, копия) */
    function factRows(s) {
      const f = st.data?.facts;
      if (!f) return [];
      const rows = [];
      const linkRow = (fact) => rows.push([t('sch.fact.link'), t(`sch.link.${linkState(fact) || 'off'}`)]);
      if (s.fact === 'wabot') linkRow('wabot');
      if (s.fact === 'observer' || s.fact === 'observerFin') linkRow(s.fact);
      if (s.fact === 'telegram') rows.push([t('sch.fact.telegram'), t(f.links.telegram.enabled ? 'sch.on' : 'sch.off')]);
      if (s.fact === 'tgGroup') rows.push([t('sch.fact.group'), t(f.links.telegram.group ? 'sch.fact.groupSet' : 'sch.fact.groupNone')]);
      if (s.fact === 'mail') rows.push([t('sch.fact.mail'), t(f.links.mail ? 'sch.on' : 'sch.off')]);
      if (s.fact === 'ws') {
        rows.push([t('sch.fact.ws'), t(f.links.ws.enabled ? 'sch.on' : 'sch.off')]);
        rows.push([t('sch.fact.wsSync'), f.links.ws.lastSyncAt ? dateTime(f.links.ws.lastSyncAt) : '—']);
      }
      if (s.fact === 'db' || s.fact === 'backup') {
        if (s.fact === 'db') rows.push([t('sch.fact.dbSize'), size(f.dbBytes)]);
        const b = f.lastBackup;
        const how = b && (b.status === 'ok' ? 'ok' : b.status === 'too_big' ? 'tooBig' : 'failed');
        rows.push([t('sch.fact.backup'), b ? `${dateTime(b.at)} · ${t(`sch.backup.${how}`)}` : t('sch.fact.backupNone')]);
      }
      if (s.fact === 'code' || s.fact === 'started') {
        rows.push([t('sch.fact.version'), f.version?.commit || '—']);
        if (f.version?.date) rows.push([t('sch.fact.versionDate'), dateTime(f.version.date)]);
        rows.push([t('sch.fact.started'), dateTime(f.startedAt)]);
      }
      return rows;
    }


    /** Карточка станции: состояние, что делает, счётчики за срок, факты, последняя ошибка, кнопки в разделы */
    function cardBody(id, { close = false } = {}) {
      const s = S[id];
      const name = t(`sch.s.${id}`).replace('\n', ' ');
      const sub = s.sub ? t(`sch.s.${id}.sub`) : '';
      const state = st.data ? stateOf(id) : null;
      const rows = [];
      const stations = st.data?.stations || {};
      for (const key of s.keys || []) {
        const x = stations[key];
        rows.push(`<div class="sch-row">
          <div class="sch-row__name">${esc(t(`sch.k.${key}`))}</div>
          <div class="sch-row__nums">
            <span>${x ? esc(tn('sch.calls', x.calls)) : esc(t('sch.noCalls'))}</span>
            ${x?.errors ? `<span class="sch-bad">${esc(tn('sch.errors', x.errors))}</span>` : ''}
            ${x?.avgMs != null ? `<span class="${x.avgMs > slowLimit(key) ? 'sch-slow' : ''}">${esc(t('sch.card.avg', { ms: fmtMs(x.avgMs), max: fmtMs(x.maxMs) }))}</span>` : ''}
          </div>
        </div>`);
      }
      const facts = factRows(s);
      const sum = stationSum(s.keys);
      const err = sum.lastError;
      const tabs = (s.tabs || []).filter((tab) => ctx.hasTab(tab));
      return `
        <div class="sch-card__head">
          <div>
            <h3>${esc(name)}</h3>
            ${sub ? `<div class="sch-card__sub">${esc(sub)}</div>` : ''}
          </div>
          ${close ? `<button type="button" class="sch-close" data-sch-close aria-label="${esc(t('sch.card.close'))}">✕</button>` : ''}
        </div>
        ${state ? `<div class="sch-state sch-state--${state}">${esc(t(`sch.state.${state}`))}</div>` : ''}
        <p class="sch-card__what">${esc(t(`sch.what.${id}`))}</p>
        ${s.keys ? `<div class="sch-card__range">${esc(t('sch.card.range', { range: t(`sch.range.${st.range}`) }))}</div>${rows.join('')}` : ''}
        ${facts.length ? `<div class="sch-facts">${facts.map(([k, v]) => `<div class="sch-fact"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>` : ''}
        ${s.keys ? `<div class="sch-err">${err
    ? `<div class="sch-err__head">${esc(t('sch.card.lastError'))} · ${esc(dateTime(err.at))}</div><div class="sch-err__text">${esc(err.message)}</div>`
    : esc(t('sch.card.noError'))}</div>` : ''}
        ${tabs.length ? `<div class="sch-card__btns">${tabs.map((tab) => `<button type="button" class="btn" data-sch-tab="${esc(tab)}">${esc(ctx.tabName(tab))} →</button>`).join('')}</div>` : ''}`;
    }

    return { stationSum, linkState, stateOf, counterText, factRows, cardBody, pct, size };
  }

  function create(ctx) {
    const { api, t, tn, esc, dateTime } = ctx;
    const st = {
      data: null, failed: false, loading: false, again: false, range: readRange(), selected: null,
      timer: null, raf: 0, dots: [], prevTotals: null, lang: null,
      root: null, svg: null, lines: [], els: {}
    };
    const { stationSum, stateOf, counterText, cardBody, pct } = model(ctx, st);

    function readRange() {
      try {
        const saved = localStorage.getItem(RANGE_KEY);
        if (RANGES.includes(saved)) return saved;
      } catch { /* хранилище недоступно */ }
      return 'hour';
    }
    function saveRange(range) {
      try { localStorage.setItem(RANGE_KEY, range); } catch { /* хранилище недоступно */ }
    }

    /* ------------------------------------------------------------ Данные */

    async function load() {
      // Загрузка уже идёт — повторим сразу после неё (сменили срок)
      if (st.loading) { st.again = true; return; }
      st.loading = true;
      const range = st.range;
      try {
        const data = await api(`/scheme?range=${range}`);
        if (range === st.range) {
          spawnDots(data.totals);
          st.data = data;
          st.failed = false;
        }
      } catch (err) {
        if (err.status === 401) { st.loading = false; return ctx.onAuth(err); }
        st.failed = true;
      }
      st.loading = false;
      update();
      if (st.again || range !== st.range) {
        st.again = false;
        load();
      }
    }

    function start() {
      stop();
      load();
      st.timer = setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
    }

    function stop() {
      clearInterval(st.timer);
      st.timer = null;
      cancelAnimationFrame(st.raf);
      st.raf = 0;
      for (const d of st.dots) d.el.remove();
      st.dots = [];
      // После возврата на вкладку точки не «догоняют» всё пропущенное разом
      st.prevTotals = null;
    }

    /* ------------------------------------------------------------ Рисунок */

    /** Пересадка шире, если строка цифр под именем длиннее рамки */
    function fitHub(e) {
      let need = 0;
      try { need = Math.ceil(e.cnt.getComputedTextLength()) + 32; } catch { /* не нарисовано — оставляем как есть */ }
      const w = Math.max(e.hub.w, need);
      e.shape.setAttribute('x', e.hub.x - w / 2);
      e.shape.setAttribute('width', w);
      e.ring = [e.hub.x - w / 2 - 8, e.ring[1], w + 16, e.ring[3]];
    }

    function el(parent, tag, attrs, text) {
      const e = document.createElementNS(NS, tag);
      for (const k in attrs) if (attrs[k] != null) e.setAttribute(k, attrs[k]);
      if (text != null) e.textContent = text;
      parent.appendChild(e);
      return e;
    }

    function build() {
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', VIEW);
      svg.setAttribute('class', 'sch-svg');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', t('sch.title'));
      st.svg = svg;
      st.els = {};
      st.lines = [];

      // Рамка сервера
      el(svg, 'rect', { x: 300, y: 140, width: 990, height: 940, rx: 30, class: 'sch-frame' });
      el(svg, 'text', { x: 322, y: 172, class: 'sch-t sch-t--frame' }, t('sch.frame.title'));
      el(svg, 'text', { x: 322, y: 191, class: 'sch-m', 'font-size': 13 }, t('sch.frame.sub'));
      el(svg, 'text', { x: 322, y: 208, class: 'sch-m', 'font-size': 12 }, t('sch.frame.containers'));
      st.els.host = el(svg, 'text', { x: 1270, y: 1064, 'text-anchor': 'end', class: 'sch-m', 'font-size': 13 }, '');

      // Линии
      for (const l of L) {
        const line = el(svg, 'polyline', {
          points: l.pts.map(([x, y]) => `${x},${y}`).join(' '), class: 'sch-line', stroke: l.c,
          'stroke-width': 8, 'stroke-dasharray': l.dash || null
        });
        st.lines.push({ def: l, el: line, len: 0 });
      }
      st.els.dots = el(svg, 'g', { class: 'sch-dots' });

      // Высокие пересадки: Caddy и наблюдатель
      const tall = (id, title, titleY, notes, cntY, doms) => {
        const [x, y, w, h] = S[id].box;
        const g = el(svg, 'g', { class: 'sch-st', 'data-sch-st': id, tabindex: 0, role: 'button', 'aria-label': title });
        const shape = el(g, 'rect', { x, y, width: w, height: h, rx: 16, class: 'sch-shape' });
        for (const [ty, text] of doms) el(g, 'text', { x: x + w / 2, y: ty, 'text-anchor': 'middle', class: 'sch-m sch-dom' }, text);
        el(g, 'text', { x: x + w / 2, y: titleY, 'text-anchor': 'middle', class: 'sch-t', 'font-size': 15, 'font-weight': 800 }, title);
        notes.forEach(([ty, text]) => el(g, 'text', { x: x + w / 2, y: ty, 'text-anchor': 'middle', class: 'sch-m', 'font-size': 12 }, text));
        const cnt = el(g, 'text', { x: x + w / 2, y: cntY, 'text-anchor': 'middle', class: 'sch-c' }, '');
        st.els[id] = { g, shape, cnt, wrapAt: w - 10 };
      };
      tall('caddy', 'Caddy', 352, [[370, t('sch.caddy.l1')], [386, t('sch.caddy.l2')]], 525,
        [[261, 'bot.jetmobility.org'], [461, 'staff.jetmobility.org'], [581, 'jetmobility.org']]);
      tall('obs', t('sch.s.obs'), 430, [[448, t('sch.obs.l1')], [464, t('sch.obs.l2')]], 500, []);

      for (const [id, s] of Object.entries(S)) {
        if (s.box) continue;
        const name = t(`sch.s.${id}`);
        const g = el(svg, 'g', { class: 'sch-st', 'data-sch-st': id, tabindex: 0, role: 'button', 'aria-label': name });
        const { x, y } = s;
        if (s.hub) {
          const w = Math.max(176, name.length * 12 + 40);
          const shape = el(g, 'rect', { x: x - w / 2, y: y - 26, width: w, height: 52, rx: 14, class: 'sch-shape' });
          el(g, 'text', { x, y: y - 3, 'text-anchor': 'middle', class: 'sch-t', 'font-size': 19, 'font-weight': 800 }, name);
          const cnt = el(g, 'text', { x, y: y + 16, 'text-anchor': 'middle', class: 'sch-c' }, '');
          st.els[id] = { g, shape, cnt, hub: { x, w }, ring: [x - w / 2 - 8, y - 34, w + 16, 68] };
          continue;
        }
        let shape;
        if (s.small) shape = el(g, 'circle', { cx: x, cy: y, r: 7, class: 'sch-shape sch-shape--small', stroke: s.small });
        else if (s.link) shape = el(g, 'rect', { x: x - 11, y: y - 11, width: 22, height: 22, rx: 5, class: 'sch-shape' });
        else shape = el(g, 'circle', { cx: x, cy: y, r: 11, class: 'sch-shape' });
        // Невидимая зона побольше — легче попасть пальцем
        el(g, 'circle', { cx: x, cy: y, r: 22, class: 'sch-hit' });
        const tx = s.pos === 'r' ? x + 20 : s.pos === 'l' ? x - 20 : x;
        const anchor = s.pos === 'r' ? 'start' : s.pos === 'l' ? 'end' : 'middle';
        if (s.small) {
          const cls = `sch-small${s.small === C.st ? ' sch-small--st' : ''}`;
          const lines = name.split('\n');
          const ty = s.pos === 'b' ? y + 26 : y + 5 - (lines.length - 1) * 9;
          lines.forEach((text, i) => el(g, 'text', { x: tx, y: ty + i * 17, 'text-anchor': anchor, class: cls }, text));
          const cnt = el(g, 'text', { x: tx, y: ty + lines.length * 17, 'text-anchor': anchor, class: 'sch-c sch-c--small' }, '');
          st.els[id] = { g, shape, cnt, ring: [x - 14, y - 14, 28, 28] };
          continue;
        }
        const sub = s.sub ? t(`sch.s.${id}.sub`) : null;
        const nLines = sub ? 3 : 2;
        const ty = s.pos === 'b' ? y + 34 : s.pos === 't' ? y - 24 - (nLines - 1) * 16 : y + 6;
        el(g, 'text', { x: tx, y: ty, 'text-anchor': anchor, class: 'sch-t', 'font-size': 16, 'font-weight': 700 }, name);
        if (sub) el(g, 'text', { x: tx, y: ty + 17, 'text-anchor': anchor, class: 'sch-m', 'font-size': 12 }, sub);
        const cnt = el(g, 'text', { x: tx, y: ty + (sub ? 33 : 17), 'text-anchor': anchor, class: 'sch-c' }, '');
        st.els[id] = { g, shape, cnt, ring: [x - 18, y - 18, 36, 36] };
      }
      st.els.ring = el(svg, 'rect', { class: 'sch-ring', rx: 14, x: -100, y: -100, width: 0, height: 0 });
      return svg;
    }

    /** Подключить вкладку (один раз; фоновые обновления портала её не трогают) */
    function mount(view) {
      if (view.querySelector('.sch') && st.lang === ctx.lang()) return;
      st.lang = ctx.lang();
      view.innerHTML = `
        <div class="sch">
          <div class="sch-bar">
            <h2 class="sch-title">${esc(t('sch.title'))}</h2>
            <div class="sch-chips" role="group" aria-label="${esc(t('sch.rangeLabel'))}">
              ${RANGES.map((r) => `<button type="button" class="chip" data-sch-range="${r}" aria-pressed="${r === st.range}">${esc(t(`sch.range.${r}`))}</button>`).join('')}
            </div>
            <span class="sch-note" data-sch-note></span>
          </div>
          <div class="sch-body">
            <div class="sch-map"><div class="sch-scroll"></div></div>
            <aside class="sch-side">
              <div class="sch-card" data-sch-card hidden></div>
              <div class="sch-legend">${legendHtml()}</div>
            </aside>
          </div>
        </div>`;
      st.root = view.querySelector('.sch');
      st.root.querySelector('.sch-scroll').appendChild(build());
      for (const line of st.lines) line.len = line.el.getTotalLength ? line.el.getTotalLength() : 0;
      update();
    }

    function legendHtml() {
      const sw = (c, key) => `<div class="sch-li"><span class="sch-sw" style="background:${c}"></span>${esc(t(`sch.legend.${key}`))}</div>`;
      return `<h3>${esc(t('sch.legend.title'))}</h3>
        ${sw(C.tg, 'tg')}${sw(C.wa, 'wa')}${sw(C.ai, 'ai')}${sw(C.st, 'st')}${sw(C.fin, 'fin')}${sw(C.ext, 'ext')}
        <div class="sch-li"><span class="sch-sw sch-sw--frame"></span>${esc(t('sch.legend.frame'))}</div>
        <div class="sch-li"><span class="sch-dotlegend sch-dotlegend--err"></span>${esc(t('sch.legend.err'))}</div>
        <div class="sch-li"><span class="sch-dotlegend sch-dotlegend--slow"></span>${esc(t('sch.legend.slow'))}</div>
        <p>${esc(t('sch.legend.read'))}</p>
        <p>${esc(t('sch.legend.terms'))}</p>`;
    }

    /** Обновить цифры, цвета, толщину линий и карточку */
    function update() {
      if (!st.root || !st.root.isConnected) return;
      const note = st.root.querySelector('[data-sch-note]');
      if (note) {
        note.textContent = st.failed ? t('sch.loadFailed')
          : !st.data ? t('sch.loading')
            : t('sch.since', { date: dateTime(st.data.since) });
        note.classList.toggle('sch-note--err', st.failed);
      }
      for (const b of st.root.querySelectorAll('[data-sch-range]')) b.setAttribute('aria-pressed', String(b.dataset.schRange === st.range));
      if (!st.data) {
        // Цифр ещё нет (первая загрузка, сменили срок) — прочерки, а не нули
        for (const id of Object.keys(S)) if (st.els[id]) st.els[id].cnt.textContent = '—';
        renderCard();
        return;
      }

      const host = st.data.facts.host || {};
      st.els.host.textContent = t('sch.frame.host', {
        cpu: pct(host.cpu), mem: pct(host.memory), disk: pct(host.disk),
        traffic: st.data.facts.traffic ? pct(st.data.facts.traffic.usedPercent) : '—'
      });

      for (const id of Object.keys(S)) {
        const e = st.els[id];
        if (!e) continue;
        const state = stateOf(id);
        e.g.setAttribute('data-state', state);
        const text = counterText(id);
        if (S[id].box) {
          // В высокой пересадке — две строки: вызовы и ошибки
          const sum = stationSum(S[id].keys);
          e.cnt.textContent = '';
          el(e.cnt, 'tspan', { x: e.cnt.getAttribute('x'), dy: 0 }, sum.calls ? tn('sch.calls', sum.calls) : t('sch.noCalls'));
          el(e.cnt, 'tspan', { x: e.cnt.getAttribute('x'), dy: 16 }, sum.errors ? tn('sch.errors', sum.errors) : t('sch.noErrors'));
        } else {
          e.cnt.textContent = S[id].small && text === t('sch.noCalls') ? '' : text;
          if (e.hub) fitHub(e);
        }
      }

      // Толщина линий: от 3 (ничего) до 14 — по самому загруженному потоку
      const sums = st.lines.map((l) => [...l.def.keys, ...(l.def.back || [])].reduce((n, k) => n + (st.data.stations[k]?.calls || 0), 0));
      const top = Math.max(1, ...sums);
      st.lines.forEach((l, i) => {
        const n = sums[i];
        const w = !l.def.keys.length ? 6 : n ? 5 + 9 * (Math.log(1 + n) / Math.log(1 + top)) : 3;
        l.el.setAttribute('stroke-width', w.toFixed(1));
        l.el.classList.toggle('sch-line--idle', Boolean(l.def.keys.length) && !n);
      });
      renderCard();
    }

    function renderCard() {
      const card = st.root?.querySelector('[data-sch-card]');
      if (!card) return;
      const ring = st.els.ring;
      const id = st.selected;
      if (!id || !S[id]) {
        card.hidden = true;
        card.innerHTML = '';
        ring.setAttribute('width', 0);
        st.root.classList.remove('sch--card');
        return;
      }
      const s = S[id];
      const r = s.box ? [s.box[0] - 8, s.box[1] - 8, s.box[2] + 16, s.box[3] + 16] : st.els[id].ring;
      ring.setAttribute('x', r[0]);
      ring.setAttribute('y', r[1]);
      ring.setAttribute('width', r[2]);
      ring.setAttribute('height', r[3]);
      card.hidden = false;
      st.root.classList.add('sch--card');
      card.innerHTML = cardBody(id, { close: true });
    }

    /* ------------------------------------------------------------ Точки */

    /** Новые вызовы с прошлой загрузки → точки по линиям, по одной на вызов */
    function spawnDots(totals) {
      const prev = st.prevTotals;
      st.prevTotals = totals;
      if (!prev || !totals || prev.boot !== totals.boot || !st.svg?.isConnected) return;
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      const delta = (k) => Math.max(0, (totals.counts[k] || 0) - (prev.counts[k] || 0));
      const now = performance.now();
      for (const line of st.lines) {
        if (!line.len) continue;
        const go = [];
        for (const k of line.def.keys) for (let i = 0; i < delta(k); i++) go.push(false);
        for (const k of line.def.back || []) for (let i = 0; i < delta(k); i++) go.push(true);
        const n = Math.min(go.length, MAX_DOTS);
        // Точки — по всему промежутку до следующей загрузки, а не пачкой
        for (let i = 0; i < n; i++) {
          const dot = el(st.els.dots, 'circle', { r: 5, class: 'sch-dot', cx: -50, cy: -50 });
          st.dots.push({ el: dot, line, back: go[i], start: now + (i * REFRESH_MS * 0.8) / n, dur: Math.max(1200, (line.len / DOT_SPEED) * 1000) });
        }
      }
      if (st.dots.length && !st.raf) st.raf = requestAnimationFrame(frame);
    }

    function frame(now) {
      st.raf = 0;
      if (!st.svg?.isConnected) { stop(); return; }
      st.dots = st.dots.filter((d) => {
        const p = (now - d.start) / d.dur;
        if (p >= 1) { d.el.remove(); return false; }
        if (p < 0) return true;
        const at = d.line.el.getPointAtLength((d.back ? 1 - p : p) * d.line.len);
        d.el.setAttribute('cx', at.x.toFixed(1));
        d.el.setAttribute('cy', at.y.toFixed(1));
        return true;
      });
      if (st.dots.length) st.raf = requestAnimationFrame(frame);
    }

    /* ------------------------------------------------------------ События */

    function select(id) {
      st.selected = st.selected === id ? null : id;
      renderCard();
      // На телефоне карточка — снизу поверх схемы; на широком экране — справа
    }

    function onClick(event) {
      const range = event.target.closest('[data-sch-range]');
      if (range) {
        if (range.dataset.schRange !== st.range) {
          st.range = range.dataset.schRange;
          saveRange(st.range);
          st.data = null;
          update();
          load();
        }
        return true;
      }
      if (event.target.closest('[data-sch-close]')) { select(null); return true; }
      const tab = event.target.closest('[data-sch-tab]');
      if (tab) { ctx.setTab(tab.dataset.schTab); return true; }
      const station = event.target.closest('[data-sch-st]');
      if (station) { select(station.dataset.schSt); return true; }
      return false;
    }

    function onKey(event) {
      if (event.key !== 'Enter' && event.key !== ' ') return false;
      const station = event.target.closest?.('[data-sch-st]');
      if (!station) return false;
      event.preventDefault();
      select(station.dataset.schSt);
      return true;
    }

    return { mount, start, stop, load, onClick, onKey };
  }

  /** Те же расчёты для «города модулей» в игре: свои данные и срок, загрузка — load(range) */
  function standalone(ctx) {
    const st = { data: null, range: 'hour' };
    const m = model(ctx, st);
    return {
      ...m, st, t: ctx.t, tn: ctx.tn, esc: ctx.esc, dateTime: ctx.dateTime, hasTab: ctx.hasTab, tabName: ctx.tabName,
      async load(range = st.range) {
        const data = await ctx.api(`/scheme?range=${range}`);
        st.data = data; st.range = range;
        return data;
      }
    };
  }

  window.STAFF_SCHEME = { create, model: standalone, stations: S, lines: L, colors: C };
})();
