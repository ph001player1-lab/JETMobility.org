/**
 * ============================================================================
 * Логика сайта в браузере (KokonCar / JetRental)
 * ============================================================================
 * Страницы, тексты и каталог собирает сервер (server/src/site) — скрипт
 * добавляет то, что зависит от действий посетителя:
 * - подбор по датам: GET /api/public/availability; «💰 Ваш бюджет» над результатами —
 *   только модели не дороже бюджета (за всю аренду или в сутки), ближе к бюджету — выше,
 *   ниже — «Чуть дороже, до +20%» (до 3 моделей);
 * - калькулятор на странице модели: GET /api/public/quote (тот же расчёт, что
 *   в портале), «ступени» сезона, доставка, даты идут дальше — в окно брони;
 * - окно брони и форма «Contact us»: POST /api/public/request → рабочая
 *   группа в Telegram с кнопками Take / Can't (с пометкой языка клиента);
 * - данные моделей для окна брони: GET /api/public/catalog.
 * Язык — из <html lang> (у каждого языка свои адреса: /ru, /th, /zh),
 * тексты — в i18n.js.
 * ============================================================================
 */
(() => {
  'use strict';

  const API = '/api/public';
  const TZ = 'Asia/Bangkok';
  const WHATSAPP = document.body.dataset.whatsapp;
  const TELEGRAM = `https://t.me/${document.body.dataset.telegram}`;
  const BRAND = document.body.dataset.brandName;
  // Языковой префикс адресов страниц: '' (английский), '/ru', '/th', '/zh'
  const PREFIX = document.body.dataset.prefix || '';
  const DICT = window.JR_I18N;
  const LOCALES = { en: 'en-GB', ru: 'ru-RU', th: 'th-TH', zh: 'zh-CN' };
  const TYPE_ICON = { scooter: '🛵', motorcycle: '🏍', car: '🚗' };
  const CATEGORY = { scooter: 'scooters', motorcycle: 'motorbikes', car: 'cars' };
  // Дизайн страницы: 'modern' (новый) или 'classic' (как старый kokoncar.com)
  const CLASSIC = document.body.dataset.theme === 'classic';
  const DAY_MS = 86400000;

  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const money = (n) => `${new Intl.NumberFormat('en-US').format(n)} ฿`;

  const state = {
    lang: DICT[document.documentElement.lang] ? document.documentElement.lang : 'en',
    catalog: new Map(),
    search: null,
    results: null,
    booking: null,
    // Карточка расчёта на странице модели: { preset(), setDates(from, to) }
    calc: null,
    // Фильтр по бюджету в результатах подбора: сумма в ฿ (0 — без фильтра), 'total' | 'day'
    budget: { value: 0, mode: 'total' }
  };
  // «Чуть дороже»: до +20% к бюджету, не больше 3 моделей
  const BUDGET_OVER = 1.2;
  const BUDGET_OVER_MAX = 3;

  /* ---------------------------------------------------------------- Языки */

  /** Текст по ключу с подстановкой {параметров} и {brand}; значения параметров не экранируются */
  /** Описание модели на языке страницы (из каталога; без перевода — английское) */
  const descOf = (info) => info.descriptions?.[state.lang] || info.description || '';

  function t(key, params = {}) {
    const text = DICT[state.lang]?.[key] ?? DICT.en[key] ?? key;
    return text.replace(/\{(\w+)\}/g, (m, name) => {
      if (name in params) return String(params[name]);
      return name === 'brand' && BRAND ? BRAND : m;
    });
  }

  function daysText(n) {
    switch (state.lang) {
      case 'ru': {
        const mod10 = n % 10;
        const mod100 = n % 100;
        const word = mod10 === 1 && mod100 !== 11 ? 'день' : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? 'дня' : 'дней';
        return `${n} ${word}`;
      }
      case 'th': return `${n} วัน`;
      case 'zh': return `${n}天`;
      default: return `${n} ${n === 1 ? 'day' : 'days'}`;
    }
  }

  const typeLabel = (type) => t(`type.${type}`);

  // «3 скутера», «из 7 скутеров»: русские формы по числу, английский — единственное/множественное,
  // тайский и китайский — счётное слово
  const NOUNS = {
    ru: { scooter: ['скутер', 'скутера', 'скутеров'], motorcycle: ['мотоцикл', 'мотоцикла', 'мотоциклов'], car: ['автомобиль', 'автомобиля', 'автомобилей'] },
    en: { scooter: ['scooter', 'scooters'], motorcycle: ['motorbike', 'motorbikes'], car: ['car', 'cars'] },
    zh: { scooter: ['踏板车'], motorcycle: ['摩托车'], car: ['汽车'] }
  };
  const ruForm = (n) => {
    const mod10 = n % 10;
    const mod100 = n % 100;
    return mod10 === 1 && mod100 !== 11 ? 0 : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? 1 : 2;
  };
  const isOne = (n) => (state.lang === 'ru' ? ruForm(n) === 0 : n === 1);
  /** «3 скутера» / «3 scooters» / «3 คัน» / «3 辆» */
  function countText(type, n) {
    const forms = NOUNS[state.lang]?.[type];
    if (state.lang === 'ru' && forms) return `${n} ${forms[ruForm(n)]}`;
    if (state.lang === 'en' && forms) return `${n} ${forms[n === 1 ? 0 : 1]}`;
    if (state.lang === 'zh') return `${n} 辆`;
    if (state.lang === 'th') return `${n} คัน`;
    return String(n);
  }
  /** Слово после «из N»: «из 7 скутеров», «из 21 скутера»; английский — по числу */
  function nounOf(type, m) {
    const forms = NOUNS[state.lang]?.[type];
    if (!forms) return '';
    if (state.lang === 'ru') return forms[ruForm(m) === 0 ? 1 : 2];
    if (state.lang === 'en') return forms[m === 1 ? 0 : 1];
    return forms[0];
  }
  const niceDate = (iso) => new Intl.DateTimeFormat(LOCALES[state.lang], { timeZone: 'UTC', day: 'numeric', month: 'short' })
    .format(new Date(`${iso}T00:00:00Z`));

  /* ------------------------------------------------ Реферальная ссылка */

  // Короткая ссылка /k7m или прежняя ?ref=КОД (агент, реклама, соцсеть): сайт помнит все коды, по
  // которым приходил человек, и отдаёт их с заявкой. Какой засчитать (срок, «агент важнее рекламы») —
  // решает сервер по настройкам вкладки «Маркетинг». Переход считаем раз за посещение. Код из адреса
  // сразу убираем: дальше клиент видит обычный jetmobility.org
  const SHORT_RE = /^[a-hjkmnp-z][2-9][a-hjkmnp-z]$/;
  function takeRefFromUrl() {
    const path = /^(\/(?:ru|th|zh))?\/([a-z0-9]{3})$/i.exec(location.pathname);
    const query = new URLSearchParams(location.search);
    const short = path && SHORT_RE.test(path[2].toLowerCase()) ? path[2].toLowerCase() : '';
    const code = short || (query.get('ref') || '').toLowerCase();
    // На странице «не найдено» адрес не трогаем: кода нет, показывать главную под ним нельзя
    if (short && document.querySelector('[data-not-found]')) return '';
    if (short || query.has('ref')) {
      query.delete('ref');
      const rest = query.toString();
      try { history.replaceState(history.state, '', `${short ? path[1] || '/' : location.pathname}${rest ? `?${rest}` : ''}${location.hash}`); } catch { /* адрес останется как был */ }
    }
    return code;
  }
  function referrals() {
    let list = [];
    try { list = JSON.parse(localStorage.getItem('jm_refs') || '[]'); } catch { list = []; }
    if (!Array.isArray(list)) list = [];
    const fromUrl = takeRefFromUrl();
    if (/^[a-z0-9_-]{3,24}$/.test(fromUrl)) {
      list = [...list.filter((r) => r && r.code !== fromUrl), { code: fromUrl, at: Date.now() }].slice(-10);
      try { localStorage.setItem('jm_refs', JSON.stringify(list)); } catch { /* без памяти — только это посещение */ }
      let counted = false;
      try { counted = sessionStorage.getItem('jm_ref_visit') === fromUrl; } catch { counted = false; }
      if (!counted) {
        fetch(`${API}/visit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ref: fromUrl }), keepalive: true }).catch(() => {});
        try { sessionStorage.setItem('jm_ref_visit', fromUrl); } catch { /* ничего */ }
      }
    }
    return list;
  }
  const REFS = referrals();
  const PAGE_OPENED_AT = Date.now();

  // «Маркетинг» считает посетителей-людей: страница открылась в настоящем браузере
  // (роботы и превью ссылок скрипт не запускают). Без cookie и данных человека —
  // сервер считает по обезличенному хешу; раз в день на вкладку браузера.
  (function seen() {
    const day = new Date().toISOString().slice(0, 10);
    try { if (sessionStorage.getItem('jm_seen') === day) return; sessionStorage.setItem('jm_seen', day); } catch { /* приватный режим — шлём */ }
    try {
      const body = JSON.stringify({ e: 'seen' });
      if (!(navigator.sendBeacon && navigator.sendBeacon(`${API}/hit`, body))) fetch(`${API}/hit`, { method: 'POST', body, keepalive: true }).catch(() => {});
    } catch { /* счётчик не важнее сайта */ }
  })();

  /* ------------------------------------------------------------------ API */

  async function api(path, body) {
    const init = body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {};
    const response = await fetch(API + path, init);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || `HTTP ${response.status}`), { code: data.error });
    return data;
  }

  const errorText = (err, fallbackKey) => (err?.code && DICT.en[`err.${err.code}`] ? t(`err.${err.code}`) : t(fallbackKey));

  // jetmobility.org: WhatsApp ведёт на бота компании — добавляем метку источника:
  // сначала сам сайт, потом коды ссылок, по которым человек приходил (агент, реклама…)
  // («Code: J4B K7M»; короткие коды — без имени агента)
  const WA_BOT = Boolean(document.body.dataset.waBot);
  const CODE_WORD = { ru: 'Код', th: 'รหัส', zh: '代码' }[state.lang] || 'Code';
  // Старые коды из памяти браузера (?ref=phuketnick) → короткие; { phuketnick: 'k7m' }
  const shorts = {};
  function waTags() {
    if (!WA_BOT) return '';
    const codes = [...new Set([document.body.dataset.siteRef, ...REFS.map((r) => r && (shorts[r.code] || r.code))].filter(Boolean))].slice(-4);
    const short = codes.filter((c) => SHORT_RE.test(c)).map((c) => c.toUpperCase());
    const old = codes.filter((c) => !SHORT_RE.test(c)).map((c) => `[ref:${c}]`);
    return [short.length ? `${CODE_WORD}: ${short.join(' ')}` : '', ...old].filter(Boolean).join(' ');
  }
  const tagged = (text) => { const tags = waTags(); return tags ? `${text}\n\n${tags}` : String(text); };

  function waLink(text) {
    return `https://wa.me/${WHATSAPP}?text=${encodeURIComponent(tagged(text))}`;
  }
  // Кнопки WhatsApp, которые нарисовал сервер, — тоже с меткой
  const serverLinks = WA_BOT ? [...document.querySelectorAll('a[href^="https://wa.me/"]')].map((a) => ({ a, url: new URL(a.href) })) : [];
  function tagServerLinks() {
    for (const { a, url } of serverLinks) {
      a.href = `https://wa.me/${url.pathname.replace(/\D/g, '')}?text=${encodeURIComponent(tagged(url.searchParams.get('text') || ''))}`;
    }
  }
  tagServerLinks();
  // Браузер помнит прежние коды — спросить короткие, чтобы имя агента не попало в сообщение
  const oldCodes = WA_BOT ? [...new Set(REFS.map((r) => r && r.code).filter((c) => c && !SHORT_RE.test(c)))].slice(-10) : [];
  if (oldCodes.length) {
    fetch(`${API}/short?codes=${encodeURIComponent(oldCodes.join(','))}`).then((r) => r.json())
      .then((d) => { Object.assign(shorts, d.short || {}); tagServerLinks(); }).catch(() => { /* останется прежняя метка */ });
  }

  // Кнопки Telegram: без метки бот не знает, что клиент пришёл с сайта. В ссылку помещается одно слово:
  // коды сайта и агента через «-» («?start=ref_b4k-k7m», сервер — refsFromText)
  function tgLink() {
    const codes = [...new Set([document.body.dataset.siteRef, ...REFS.map((r) => r && (shorts[r.code] || r.code))].filter((c) => c && SHORT_RE.test(c)))].slice(-4);
    return codes.length ? `${TELEGRAM}?start=ref_${codes.join('-')}` : TELEGRAM;
  }
  // Ставим в момент нажатия — так работают и кнопки сервера, и карточки, которые рисует сайт;
  // ссылку с кодом брони (bk_…) не трогаем
  function tagTelegram(event) {
    const a = event.target?.closest?.('a[href]');
    if (a && a.getAttribute('href') === TELEGRAM) a.href = tgLink();
  }
  for (const name of ['pointerdown', 'click', 'auxclick']) document.addEventListener(name, tagTelegram, true);

  /* ---------------------------------------------------------------- Шапка */

  function bindHeader() {
    const burger = $('.burger');
    const nav = $('#nav');
    burger.addEventListener('click', () => {
      const open = !nav.classList.contains('is-open');
      nav.classList.toggle('is-open', open);
      burger.setAttribute('aria-expanded', String(open));
    });
    nav.addEventListener('click', (e) => {
      if (e.target.closest('a')) {
        nav.classList.remove('is-open');
        burger.setAttribute('aria-expanded', 'false');
      }
    });
  }

  /* ------------------------------------------------------------- Карточки */

  const icon = (name, size = 20) => `<svg width="${size}" height="${size}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

  /** Фото с фоном (.jpg) заполняют карточку целиком, вырезанные (.webp/.png) — по центру */
  const isFullPhoto = (photo) => /\.jpe?g$/i.test(photo || '');

  /** Адрес страницы модели на текущем языке (как на сервере: /ru/cars/honda-city) */
  const modelUrl = (item) => (item.slug && CATEGORY[item.type] ? `${PREFIX}/${CATEGORY[item.type]}/${item.slug}` : null);

  function media(item, badge = '') {
    const icon = TYPE_ICON[item.type] || '🚘';
    const img = item.photo
      ? `<img src="${esc(item.photo)}" alt="${esc(item.model)}" loading="lazy" width="320" height="220" data-icon="${icon}" />`
      : `<span class="vcard__placeholder" aria-hidden="true">${icon}</span>`;
    const cls = `vcard__media${isFullPhoto(item.photo) ? ' vcard__media--photo' : ''}`;
    const href = modelUrl(item);
    return href
      ? `<a class="${cls}" href="${esc(href)}" tabindex="-1" aria-hidden="true">${badge}${img}</a>`
      : `<div class="${cls}">${badge}${img}</div>`;
  }

  // Файла по ссылке из Catalog нет (опечатка, ещё не выложен) → значок вместо пустой рамки
  document.addEventListener('error', (event) => {
    const img = event.target;
    if (!(img instanceof HTMLImageElement)) return;
    if (img.id === 'book-photo') { img.hidden = true; return; }
    const box = img.closest('.gal__slide, .gal__thumb, .vcard__media, .cl-card__media, .cl-model__media');
    if (!box) return;
    box.classList.remove('vcard__media--photo', 'is-photo');
    img.outerHTML = `<span class="vcard__placeholder" aria-hidden="true">${img.dataset.icon || '🚘'}</span>`;
  }, true);

  function actions(model, type, waText) {
    return `
      <div class="vcard__actions">
        <button class="btn btn--primary btn--sm" type="button" data-book="${esc(model)}"${type ? ` data-type="${esc(type)}"` : ''}>${esc(t('card.book'))}</button>
        <a class="btn btn--wa btn--sm" href="${esc(waLink(waText))}" target="_blank" rel="noopener" aria-label="${esc(model)} — WhatsApp">${icon('wa')}</a>
        <a class="btn btn--tg btn--sm" href="${TELEGRAM}" target="_blank" rel="noopener" aria-label="${esc(model)} — Telegram">${icon('tg')}</a>
      </div>`;
  }

  function priceLines(price, days) {
    if (price?.total) {
      const deposit = price.deposit ? ` · ${esc(t('card.deposit', { amount: money(price.deposit) }))}` : '';
      return `<div class="vcard__price">${t('card.perDay', { price: money(price.perDay) })}</div>
              <div class="vcard__total">${t('card.total', { total: money(price.total), days: esc(daysText(days)) })}${deposit}</div>`;
    }
    if (price?.fromPerDay) return `<div class="vcard__price">${t('card.from', { price: money(price.fromPerDay) })}</div>`;
    return `<div class="vcard__price"><span class="vcard__ask">${esc(t('card.ask'))}</span></div>`;
  }

  // Значки плашек карточки (как в server/src/site/classic.js)
  const ICON_SPEC = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.4" d="M12 8.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6zm0-5.2 1.3 2.4 2.7-.6.6 2.7 2.4 1.3-1.2 2.5 1.2 2.5-2.4 1.3-.6 2.7-2.7-.6L12 21l-1.3-2.4-2.7.6-.6-2.7L5 15.2l1.2-2.5L5 10.2l2.4-1.3.6-2.7 2.7.6z"/></svg>';
  const ICON_PRICE = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.4" d="M3.5 12.6 11.4 4.7a1.6 1.6 0 0 1 1.2-.5H19a.8.8 0 0 1 .8.8v6.4a1.6 1.6 0 0 1-.5 1.2l-7.9 7.9a1.6 1.6 0 0 1-2.3 0l-5.6-5.6a1.6 1.6 0 0 1 0-2.3zM16 8.1a.9.9 0 1 0 0-1.8.9.9 0 0 0 0 1.8zM9.6 13.3l3.1 3.1M8 15l1.8 1.8"/></svg>';

  /** Карточка результата подбора в дизайне classic — как карточки на страницах */
  function classicResultCard(option, search, info, waText) {
    const words = option.model.split(/\s+/);
    const n = /^royal enfield/i.test(option.model) ? 2 : 1;
    const href = modelUrl(info);
    const baht = (v) => `${new Intl.NumberFormat('en-US').format(v)}฿`;
    // Итог за выбранные даты — крупно, ниже срок и ≈ цена за сутки (без дат карточки — «от …»)
    const price = option.price?.total
      ? `<li class="cl-card__quote">${ICON_PRICE}<span><b>${esc(money(option.price.total))}</b><small>${esc(daysText(search.days))} · ≈ ${esc(t('cl.perDay', { price: baht(option.price.perDay) }))}</small></span></li>`
      : `<li>${ICON_PRICE}<span>${option.price?.fromPerDay ? esc(t('cl.from', { price: baht(option.price.fromPerDay) })) : esc(t('card.ask'))}</span></li>`;
    const photo = info.photo
      ? `<img src="${esc(info.photo)}" alt="${esc(option.model)}" loading="lazy" width="320" height="220" data-icon="${TYPE_ICON[info.type] || '🚘'}" />`
      : `<span class="vcard__placeholder" aria-hidden="true">${TYPE_ICON[info.type] || '🚘'}</span>`;
    return `
      <article class="cl-card"${info.look ? ` style="${esc(info.look)}"` : ''}>
        <${href ? `a href="${esc(href)}"` : 'div'} class="cl-card__media${isFullPhoto(info.photo) ? ' is-photo' : ''}"><span class="badge badge--free">${esc(t('badge.dates'))}</span>${photo}</${href ? 'a' : 'div'}>
        <h3 class="cl-card__title">${href ? `<a href="${esc(href)}">` : '<span>'}<b>${esc(words.slice(0, n).join(' '))}</b> <span>${esc(words.slice(n).join(' ')) || '&nbsp;'}</span>${href ? '</a>' : '</span>'}</h3>
        <ul class="cl-card__pills">${descOf(info) ? `<li>${ICON_SPEC}<span>${esc(descOf(info))}</span></li>` : '<li class="is-empty" aria-hidden="true"></li>'}${price}</ul>
        <div class="cl-card__actions">
          <button class="cl-btn cl-btn--dark" type="button" data-book="${esc(option.model)}" data-type="${esc(search.type)}">${esc(t('card.book'))}</button>
          <a class="cl-btn cl-btn--wa cl-btn--round" href="${esc(waLink(waText))}" target="_blank" rel="noopener" aria-label="WhatsApp" title="WhatsApp">${icon('wa', 22)}</a>
          <a class="cl-btn cl-btn--tg cl-btn--round" href="${esc(TELEGRAM)}" target="_blank" rel="noopener" aria-label="Telegram" title="Telegram">${icon('tg', 22)}</a>
        </div>
      </article>`;
  }

  function resultCard(option, search) {
    const info = state.catalog.get(option.model) || { model: option.model, type: search.type };
    const waText = t('wa.modelDates', { model: option.model, from: niceDate(search.from), to: niceDate(search.to) });
    if (CLASSIC) return classicResultCard(option, search, info, waText);
    return `
      <article class="vcard">
        ${media({ ...info, model: option.model }, `<span class="badge badge--free">${esc(t('badge.dates'))}</span>`)}
        <div class="vcard__body">
          ${descOf(info) ? `<div class="vcard__spec">${esc(descOf(info))}</div>` : ''}
          <h3>${modelUrl(info) ? `<a href="${esc(modelUrl(info))}">${esc(option.model)}</a>` : esc(option.model)}</h3>
          ${priceLines(option.price, search.days)}
          ${actions(option.model, search.type, waText)}
        </div>
      </article>`;
  }

  /* --------------------------------------------------------------- Каталог */

  // Карточки на странице уже есть (их рисует сервер); данные моделей нужны
  // для окна брони и результатов подбора — фото, цена «от», адрес страницы
  async function loadCatalog() {
    try {
      const { models } = await api('/catalog');
      models.forEach((m) => state.catalog.set(m.model, m));
    } catch {
      /* без каталога окно брони покажет только название модели */
    }
  }

  /* ---------------------------------------------------- Подбор по датам */

  const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
  const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;
  const isIso = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

  // Даты, выбранные один раз (подбор, калькулятор, окно брони), идут дальше — на
  // страницу модели и в «Забронировать»; помним 3 дня, прошедшие не предлагаем
  const DATES_KEY = 'jm_dates';
  function savedDates() {
    try {
      const d = JSON.parse(localStorage.getItem(DATES_KEY) || 'null');
      if (d && isIso(d.from) && isIso(d.to) && d.from >= todayIso() && d.to > d.from && Date.now() - d.at < 3 * DAY_MS) return { from: d.from, to: d.to };
    } catch { /* без памяти — даты по умолчанию */ }
    return null;
  }
  function saveDates(from, to) {
    if (!isIso(from) || !isIso(to) || to <= from) return;
    try { localStorage.setItem(DATES_KEY, JSON.stringify({ from, to, at: Date.now() })); } catch { /* только эта страница */ }
  }
  // Как в окне брони: получение завтра, возврат через неделю
  function defaultDates() {
    const from = addDays(todayIso(), 1);
    return { from, to: addDays(from, 7) };
  }

  function setupDateInputs(fromInput, toInput, from, to) {
    fromInput.min = todayIso();
    fromInput.value = from;
    toInput.min = addDays(from, 1);
    toInput.value = to;
    fromInput.addEventListener('change', () => {
      if (!fromInput.value) return;
      toInput.min = addDays(fromInput.value, 1);
      if (!toInput.value || toInput.value <= fromInput.value) toInput.value = addDays(fromInput.value, 7);
    });
  }

  function renderResults() {
    const { search, models, error } = state.results;
    const period = `${niceDate(search.from)} – ${niceDate(search.to)}`;
    const grid = $('#results-grid');
    const errorBox = $('#results-error');
    errorBox.hidden = !error;
    errorBox.textContent = error ? errorText(error, 'results.error') : '';
    if (!models) {
      if ($('#results-over')) $('#results-over').hidden = true;
      $('#results-title').textContent = period;
      grid.innerHTML = error ? '' : '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>';
      return;
    }
    // Занятые на эти даты — только те, что есть на сайте (у проданных и скрытых карточек нет)
    const allBusy = (state.results.busy || []).filter((b) => state.catalog.has(b.model) || !state.catalog.size);
    const total = models.length + allBusy.length;
    // Бюджет: не дороже — ближе к бюджету выше; «чуть дороже» — до +20%; без точной цены на даты не сравниваем
    const budget = state.budget.value;
    const val = (price) => (state.budget.mode === 'day' ? price?.perDay : price?.total) || 0;
    const priced = budget ? models.filter((o) => o.price?.total) : models;
    const fit = budget ? priced.filter((o) => val(o.price) <= budget).sort((a, b) => val(b.price) - val(a.price)) : models;
    const over = budget ? priced.filter((o) => val(o.price) > budget && val(o.price) <= budget * BUDGET_OVER)
      .sort((a, b) => val(a.price) - val(b.price)).slice(0, BUDGET_OVER_MAX) : [];
    const busy = budget ? allBusy.filter((b) => b.price?.total && val(b.price) <= budget) : allBusy;
    const periodDays = `${period} (${daysText(search.days)})`;
    $('#results-title').textContent = budget
      ? t('budget.of', { n: fit.length, m: total, noun: nounOf(search.type, total), period: periodDays })
      : allBusy.length
        ? t('results.of', { n: models.length, m: total, noun: nounOf(search.type, total), period: periodDays })
        : t('results.title', { period, days: daysText(search.days) });
    const askText = t('wa.need', { type: typeLabel(search.type).toLowerCase(), from: niceDate(search.from), to: niceDate(search.to) });
    const askLink = `<a href="${esc(waLink(askText))}" target="_blank" rel="noopener">${esc(t('results.noneLink'))}</a>`;
    grid.innerHTML = fit.length
      ? fit.map((o) => resultCard(o, search)).join('')
      : `<p class="muted">${!models.length ? t('results.none', { link: askLink }) : over.length ? esc(t('budget.none')) : t('budget.noneAtAll', { link: askLink })}</p>`;
    const overBox = $('#results-over');
    if (overBox) {
      overBox.hidden = !over.length;
      $('#results-over-grid').innerHTML = over.map((o) => resultCard(o, search)).join('');
    }
    const bar = $('#results-busybar');
    const busyGrid = $('#results-busy');
    $('#results [data-more-list]').dataset.type = search.type;
    bar.hidden = !busy.length || !fit.length;
    busyGrid.hidden = !busy.length;
    const many = (n) => ({ count: countText(search.type, n), n, noun: nounOf(search.type, n) });
    bar.textContent = busy.length ? t(isOne(busy.length) ? 'results.busy1' : 'results.busyN', many(busy.length)) : '';
    busyGrid.innerHTML = busy.map((b) => busyCard(b, search)).join('');
    window.dispatchEvent(new Event('jm:more'));
  }

  /**
   * Карточка модели, занятой на выбранные даты: тот же вид, «Занят на ваши даты» и с какого дня свободна.
   * Занята — только бронью, арендой или ремонтом: заявки машину не держат (решение владельца 22.12).
   */
  function busyCard(item, search) {
    const info = state.catalog.get(item.model) || { model: item.model, type: search.type };
    const href = modelUrl(info);
    const when = item.freeFrom ? t('card.freeFrom', { date: niceDate(item.freeFrom) }) : t('card.freeLater');
    const badge = `<span class="badge badge--busy">${esc(t('badge.busyDates'))}</span>`;
    const waText = t('wa.modelDates', { model: item.model, from: niceDate(search.from), to: niceDate(search.to) });
    const book = (cls) => `<button class="${cls}" type="button" data-book="${esc(item.model)}" data-type="${esc(search.type)}">${esc(t('card.book'))}</button>`;
    const more = href ? `<a class="${CLASSIC ? 'cl-btn cl-btn--dark' : 'btn btn--primary btn--sm'}" href="${esc(href)}">${esc(t('card.seeMore'))}</a>` : '';
    if (!CLASSIC) {
      return `
      <article class="vcard is-busy">
        ${media({ ...info, model: item.model }, badge)}
        <div class="vcard__body">
          <h3>${href ? `<a href="${esc(href)}">${esc(item.model)}</a>` : esc(item.model)}</h3>
          <div class="vcard__price"><span class="vcard__ask">${esc(when)}</span></div>
          <div class="vcard__actions">${more || book('btn btn--primary btn--sm')}<a class="btn btn--wa btn--sm" href="${esc(waLink(waText))}" target="_blank" rel="noopener" aria-label="${esc(item.model)} — WhatsApp">${icon('wa')}</a></div>
        </div>
      </article>`;
    }
    const words = item.model.split(/\s+/);
    const n = /^royal enfield/i.test(item.model) ? 2 : 1;
    const photo = info.photo
      ? `<img src="${esc(info.photo)}" alt="${esc(item.model)}" loading="lazy" width="320" height="220" data-icon="${TYPE_ICON[info.type] || '🚘'}" />`
      : `<span class="vcard__placeholder" aria-hidden="true">${TYPE_ICON[info.type] || '🚘'}</span>`;
    return `
      <article class="cl-card is-busy"${info.look ? ` style="${esc(info.look)}"` : ''}>
        <${href ? `a href="${esc(href)}"` : 'div'} class="cl-card__media${isFullPhoto(info.photo) ? ' is-photo' : ''}">${badge}${photo}</${href ? 'a' : 'div'}>
        <h3 class="cl-card__title">${href ? `<a href="${esc(href)}">` : '<span>'}<b>${esc(words.slice(0, n).join(' '))}</b> <span>${esc(words.slice(n).join(' ')) || '&nbsp;'}</span>${href ? '</a>' : '</span>'}</h3>
        <ul class="cl-card__pills">${descOf(info) ? `<li>${ICON_SPEC}<span>${esc(descOf(info))}</span></li>` : '<li class="is-empty" aria-hidden="true"></li>'}<li class="cl-card__when"><span>${esc(when)}</span></li></ul>
        <div class="cl-card__actions">
          ${more || book('cl-btn cl-btn--dark')}
          <a class="cl-btn cl-btn--wa cl-btn--round" href="${esc(waLink(waText))}" target="_blank" rel="noopener" aria-label="WhatsApp" title="WhatsApp">${icon('wa', 22)}</a>
          <a class="cl-btn cl-btn--tg cl-btn--round" href="${esc(TELEGRAM)}" target="_blank" rel="noopener" aria-label="Telegram" title="Telegram">${icon('tg', 22)}</a>
        </div>
      </article>`;
  }

  function bindSearch() {
    const form = $('#search-form');
    if (!form) return; // на странице «не найдено» подбора нет
    const start = savedDates() || defaultDates();
    setupDateInputs(form.from, form.to, start.from, start.to);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const button = $('button[type="submit"]', form);
      const search = { type: form.type.value, from: form.from.value, to: form.to.value };
      saveDates(search.from, search.to);
      $('#results').hidden = false;
      state.results = { search, models: null, error: null };
      renderResults();
      $('#results').scrollIntoView({ behavior: 'smooth', block: 'start' });
      button.disabled = true;
      try {
        const data = await api(`/availability?type=${encodeURIComponent(search.type)}&from=${search.from}&to=${search.to}`);
        state.search = { ...search, days: data.days };
        state.results = { search: state.search, models: data.models, busy: data.busy || [], error: null };
      } catch (err) {
        state.results = { search, models: null, error: err };
      } finally {
        button.disabled = false;
      }
      renderResults();
    });

    // «💰 Ваш бюджет»: фильтр уже найденных моделей — без нового запроса
    const budgetInput = $('#budget-input');
    if (budgetInput) {
      budgetInput.addEventListener('input', () => {
        const digits = budgetInput.value.replace(/[^\d]/g, '').slice(0, 9);
        state.budget.value = Number(digits) || 0;
        if (state.results?.models) renderResults();
      });
      budgetInput.addEventListener('change', () => {
        budgetInput.value = state.budget.value ? new Intl.NumberFormat('en-US').format(state.budget.value) : '';
      });
      document.querySelectorAll('[data-budget-mode]').forEach((btn) => btn.addEventListener('click', () => {
        state.budget.mode = btn.dataset.budgetMode === 'day' ? 'day' : 'total';
        document.querySelectorAll('[data-budget-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
        if (state.results?.models) renderResults();
      }));
    }

    $('#results-close').addEventListener('click', () => {
      $('#results').hidden = true;
      state.search = null;
      state.results = null;
    });
  }

  /* ------------------------------------ Калькулятор на странице модели */

  // Верхние границы ступеней прайса (дней) — как в server/src/pricing.js
  const TIER_MAX = [2, 6, 13, 27, Infinity];
  const TIER_TEXT = ['1–2', '3–6', '7–13', '14–27', '28+'];

  function bindCalc() {
    const box = $('[data-calc]');
    if (!box) return;
    const form = $('.cl-calc__box', box);
    const out = $('.cl-calc__out', box);
    const depositLine = $('.cl-calc__deposit', box);
    const book = $('.cl-calc__book', box);
    const model = box.dataset.model;
    const deliveryThb = Number(box.dataset.delivery) || 0;
    const chips = [...box.querySelectorAll('[data-season-chip]')];
    const panels = [...box.querySelectorAll('.cl-steps__season')];
    let last = null;
    let timer = null;
    let seq = 0;
    // Сезон выбрали кнопкой — не переключаем его сами, пока не сменят дату получения
    let picked = false;

    const trips = () => [form.deliverTo.checked && 'to', form.deliverBack.checked && 'back'].filter(Boolean);

    function showSeason(index) {
      chips.forEach((chip, i) => chip.setAttribute('aria-pressed', String(i === index)));
      panels.forEach((panel, i) => { panel.hidden = i !== index; });
    }

    function markTier(days) {
      const tier = TIER_MAX.findIndex((max) => days <= max);
      box.querySelectorAll('.cl-st').forEach((el) => el.classList.toggle('is-on', Number(el.dataset.tier) === tier));
    }

    const seasonName = (p) => (p.key && DICT.en[`season.${p.key}`] ? t(`season.${p.key}`) : p.name);
    const span = (p) => (p.days === 1 ? niceDate(p.from) : `${niceDate(p.from)} – ${niceDate(p.to)}`);

    function render() {
      if (!last) return;
      if (last.error) {
        out.innerHTML = `<p class="cl-calc__err">${esc(last.error)}</p>`;
        depositLine.hidden = true;
        book.disabled = true;
        return;
      }
      book.disabled = false;
      const { data } = last;
      const status = `<p class="cl-calc__status ${data.free ? 'is-ok' : 'is-warn'}">${esc(t(data.free ? 'calc.free' : 'calc.busy'))}</p>`;
      const q = data.quote;
      if (!q) {
        out.innerHTML = `${status}<p class="cl-calc__ask">${esc(t('calc.noPrice'))}</p>`;
        depositLine.hidden = true;
        return;
      }
      const extra = trips().length * deliveryThb;
      const rows = q.parts.map((p) => `
        <li><i class="cl-dot" style="background:${esc(p.color)}"></i><span>${esc(span(p))}</span><b>${esc(money(p.sum))}</b>
          <small>${esc(seasonName(p))} · ${esc(daysText(p.days))} × ${esc(money(p.price))}</small></li>`).join('');
      const tripRows = trips().map((d) => `
        <li><i class="cl-dot cl-dot--trip"></i><span>${esc(t(d === 'to' ? 'calc.deliverTo' : 'calc.deliverBack'))}</span><b>${esc(money(deliveryThb))}</b></li>`).join('');
      out.innerHTML = `${status}
        <div class="cl-calc__total">
          <span>${esc(t('calc.days', { days: daysText(data.days), tier: TIER_TEXT[q.tier] }))}</span>
          <b>${esc(money(q.total + extra))}</b>
          <span>${esc(t('calc.perDay', { price: money(q.perDay) }))}${extra ? ` · ${esc(t('calc.withDelivery'))}` : ''}</span>
        </div>
        <div class="cl-calc__bar" aria-hidden="true">${q.parts.map((p) => `<i style="flex:${p.days};background:${esc(p.color)}"></i>`).join('')}</div>
        <ul class="cl-calc__parts">${rows}${tripRows}</ul>`;
      depositLine.hidden = !q.deposit;
      depositLine.textContent = q.deposit ? t('calc.deposit', { amount: money(q.deposit) }) : '';
    }

    function recalc() {
      clearTimeout(timer);
      const from = form.from.value;
      const to = form.to.value;
      let error = null;
      if (!isIso(from) || !isIso(to)) error = 'invalid_dates';
      else if (from < todayIso()) error = 'date_past';
      else if (to <= from) error = 'date_order';
      else if (daysBetween(from, to) > 366) error = 'too_long';
      if (error) {
        seq += 1;
        box.classList.remove('is-busy');
        last = { error: t(`err.${error}`) };
        render();
        return;
      }
      saveDates(from, to);
      markTier(daysBetween(from, to));
      box.classList.add('is-busy');
      const my = ++seq;
      timer = setTimeout(async () => {
        try {
          const data = await api(`/quote?model=${encodeURIComponent(model)}&from=${from}&to=${to}`);
          if (my !== seq) return;
          last = { data };
          if (!picked) {
            const i = chips.findIndex((chip) => chip.dataset.name === data.season);
            if (i >= 0) showSeason(i);
          }
        } catch (err) {
          if (my !== seq) return;
          last = { error: errorText(err, 'calc.fail') };
        }
        box.classList.remove('is-busy');
        render();
      }, 250);
    }

    const start = savedDates() || defaultDates();
    setupDateInputs(form.from, form.to, start.from, start.to);
    form.from.addEventListener('change', () => { picked = false; recalc(); });
    form.to.addEventListener('change', recalc);
    form.addEventListener('submit', (e) => e.preventDefault());
    form.deliverTo.addEventListener('change', render);
    form.deliverBack.addEventListener('change', render);
    box.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-season-chip]');
      if (!chip) return;
      picked = true;
      showSeason(Number(chip.dataset.seasonChip));
    });

    state.calc = {
      preset: () => ({ from: form.from.value, to: form.to.value, delivery: trips(), deliveryThb }),
      setDates(from, to) {
        if (!isIso(from) || !isIso(to) || (from === form.from.value && to === form.to.value)) return;
        form.from.value = from;
        form.to.min = addDays(from, 1);
        form.to.value = to;
        picked = false;
        recalc();
      }
    };
    recalc();
  }

  /* --------------------------------------------------------- Бронирование */

  const dialog = $('#book-dialog');
  const bookForm = $('#book-form');
  let estimateTimer = null;

  function refreshBookingTexts() {
    const { model, type } = state.booking;
    const info = state.catalog.get(model) || {};
    $('#book-type').textContent = type ? typeLabel(type) : '';
    $('#book-price').innerHTML = info.priceFrom ? t('card.from', { price: money(info.priceFrom) }) : '';
    if (!$('#book-done').hidden && state.booking.requestId) {
      $('#done-title').textContent = t('done.title', { id: state.booking.requestId });
    }
    if (state.booking.sent && !$('#book-sent').hidden) showSent(state.booking.sent);
    updateWaLink();
    updateEstimate();
  }

  /** preset — из карточки расчёта: { from, to, delivery: ['to', 'back'], deliveryThb } */
  function openBooking(model, typeHint, preset = null) {
    const info = state.catalog.get(model) || { model, type: typeHint };
    state.booking = {
      model,
      type: info.type || typeHint,
      openedAt: Date.now(),
      delivery: preset?.delivery || [],
      deliveryThb: preset?.deliveryThb || 0,
      // Комбо (модель свободна часть срока + замена): план с сервера и выбор клиента
      comboPlan: null,
      combo: null
    };

    $('#book-title').textContent = model;
    const photo = $('#book-photo');
    photo.hidden = !info.photo;
    photo.classList.toggle('is-photo', isFullPhoto(info.photo));
    if (info.photo) photo.src = info.photo;

    const dates = (preset?.from && preset.to > preset.from ? preset : null) || state.search || savedDates() || defaultDates();
    const { from, to } = dates;
    bookForm.from.value = from;
    bookForm.to.value = to;
    bookForm.from.min = todayIso();
    bookForm.to.min = addDays(from, 1);

    setStatus(bookForm, '');
    bookForm.hidden = false;
    $('#book-done').hidden = true;
    const sent = $('#book-sent');
    if (sent) sent.hidden = true;
    showPhoneBox(bookForm, false);
    refreshBookingTexts();
    dialog.showModal();
  }

  function updateWaLink() {
    if (!$('#book-wa')) return;
    const { model } = state.booking;
    const from = bookForm.from.value;
    const to = bookForm.to.value;
    $('#book-wa').href = waLink(from && to
      ? t('wa.modelDates', { model, from: niceDate(from), to: niceDate(to) })
      : t('wa.model', { model }));
  }

  function updateEstimate() {
    clearTimeout(estimateTimer);
    const box = $('#book-estimate');
    const { model, type } = state.booking;
    const from = bookForm.from.value;
    const to = bookForm.to.value;
    state.booking.comboPlan = null;
    state.booking.combo = null;
    if (!type || !from || !to || to <= from) {
      box.hidden = true;
      return;
    }
    estimateTimer = setTimeout(async () => {
      try {
        const data = await api(`/availability?type=${type}&from=${from}&to=${to}&model=${encodeURIComponent(model)}`);
        const option = data.models.find((m) => m.model === model);
        box.hidden = false;
        box.classList.toggle('is-warn', !option);
        box.classList.remove('is-combo');
        if (!option && data.wanted?.combo) {
          // Комбо: эти дни — нужная модель, остальные — замена (привезём и заберём сами)
          renderCombo(box, data.wanted.combo);
        } else if (!option) {
          // Свободна на часть срока (50% и больше) — эти дни и замена на остальные; иначе — похожие
          const w = data.wanted;
          const dm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
          const similar = (w?.similar || []).map((x) => x.model).join(', ');
          if (w?.partial) {
            const free = w.ranges.map((r) => (r.from === r.to ? dm(r.from) : `${dm(r.from)}–${dm(r.to)}`)).join(', ');
            box.textContent = `${t('est.partial', { free, n: w.freeDays, days: w.days })}${similar ? ` ${t('est.similar', { list: similar })}` : ''}`;
          } else {
            box.textContent = similar ? `${t('est.busy')} ${t('est.similar', { list: similar })}` : t('est.none');
          }
        } else if (option.price?.total) {
          const trips = state.booking.delivery.length * state.booking.deliveryThb;
          box.textContent = t('est.price', { perDay: money(option.price.perDay), total: money(option.price.total), days: daysText(data.days) })
            + (trips ? t('est.delivery', { amount: money(trips) }) : '');
        } else {
          box.textContent = t('est.ok', { days: daysText(data.days) });
        }
      } catch {
        box.hidden = true;
      }
    }, 300);
  }

  /** Блок «🔀 Комбо» в окне брони: куски по датам, итог, залог и галочка «Бронировать комбо» */
  function renderCombo(box, c) {
    const dm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
    const period = (s) => (s.from === s.to ? dm(s.from) : `${dm(s.from)}–${dm(s.to)}`);
    box.classList.remove('is-warn');
    box.classList.add('is-combo');
    box.replaceChildren();
    const add = (tag, cls, text) => {
      const el = document.createElement(tag);
      if (cls) el.className = cls;
      if (text != null) el.textContent = text;
      box.append(el);
      return el;
    };
    add('p', 'book__combo-head', t(c.sameModel ? 'est.comboSame' : 'est.combo', { n: c.wantedDays, days: c.days }));
    const list = add('ul', 'book__combo-list');
    c.segments.forEach((s) => {
      const li = document.createElement('li');
      li.textContent = `${period(s)} · ${s.model} · ${daysText(s.days)}${s.total ? ` · ${money(s.total)}` : ''}`;
      if (s.wanted) li.className = 'is-wanted';
      list.append(li);
    });
    add('p', 'book__combo-sum', [
      c.total ? t('est.comboTotal', { total: money(c.total), days: daysText(c.days) }) : t('est.comboLater'),
      c.deposit ? t('est.comboDeposit', { deposit: money(c.deposit) }) : ''
    ].filter(Boolean).join(' '));
    add('p', 'book__combo-note', t('est.comboSwap'));
    const label = add('label', 'book__combo-take');
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = true;
    label.append(check, document.createTextNode(` ${t('est.comboTake')}`));
    state.booking.comboPlan = c;
    state.booking.combo = c;
    check.addEventListener('change', () => {
      state.booking.combo = check.checked ? state.booking.comboPlan : null;
      updateWaLink();
    });
    updateWaLink();
  }

  function setStatus(form, text, kind = '') {
    const status = $('.form__status', form);
    status.textContent = text;
    status.className = `form__status${kind ? ` is-${kind}` : ''}`;
  }

  function bindBooking() {
    document.addEventListener('click', (e) => {
      const book = e.target.closest('[data-book]');
      if (book) openBooking(book.dataset.book, book.dataset.type, book.closest('[data-calc]') && state.calc ? state.calc.preset() : null);
      if (e.target.closest('[data-close]')) dialog.close();
    });
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

    // Новые даты в окне брони — запомнить и показать в карточке расчёта на странице
    const datesChanged = () => {
      saveDates(bookForm.from.value, bookForm.to.value);
      state.calc?.setDates(bookForm.from.value, bookForm.to.value);
      updateWaLink();
      updateEstimate();
    };
    bookForm.from.addEventListener('change', () => {
      if (bookForm.from.value) {
        bookForm.to.min = addDays(bookForm.from.value, 1);
        if (!bookForm.to.value || bookForm.to.value <= bookForm.from.value) bookForm.to.value = addDays(bookForm.from.value, 7);
      }
      datesChanged();
    });
    bookForm.to.addEventListener('change', datesChanged);

    bindMessengerBooking();
    bookForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      // Окно с мессенджерами: «Отправить заявку» — только из блока «Нет WhatsApp и Telegram?»
      const phoneBox = $('[data-phone-box]', bookForm);
      if (phoneBox && phoneBox.hidden) return;
      const button = $('button[type="submit"]', bookForm);
      button.disabled = true;
      setStatus(bookForm, t('form.sending'));
      try {
        const result = await api('/request', {
          name: bookForm.name.value,
          phone: bookForm.phone.value,
          message: bookForm.message.value,
          // Отель или адрес — отдельной строкой в заявке
          stay: bookForm.stay.value,
          type: state.booking.type,
          model: state.booking.model,
          from: bookForm.from.value,
          to: bookForm.to.value,
          lang: state.lang,
          refs: REFS,
          // Доставка из карточки расчёта: привезти / забрать в конце
          delivery: state.booking.delivery,
          combo: Boolean(state.booking.combo),
          website: bookForm.website.value,
          // Сколько заполняли форму: мгновенная отправка — признак робота
          ms: Date.now() - (state.booking.openedAt || PAGE_OPENED_AT)
        });
        state.booking.requestId = result.id || null;
        $('#done-title').textContent = result.id ? t('done.title', { id: result.id }) : t('done.titleNoId');
        bookForm.hidden = true;
        $('#book-done').hidden = false;
        bookForm.message.value = '';
        bookForm.stay.value = '';
      } catch (err) {
        setStatus(bookForm, errorText(err, 'book.fail'), 'error');
      } finally {
        button.disabled = false;
      }
    });
  }

  /* ------------------------------------- Бронь через WhatsApp или Telegram */

  // Сайт с ботом в WhatsApp (jetmobility.org): бронь уходит сообщением в WhatsApp или Telegram с кодом
  // заявки. Сайт сохраняет черновик под кодом (POST /draft), бот по коду создаёт заявку обычным путём.
  // Первым пишет клиент — номеру компании ничего не грозит. Телефон — только если мессенджеров нет.
  const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

  function newCode() {
    const bytes = new Uint8Array(5);
    if (window.crypto?.getRandomValues) window.crypto.getRandomValues(bytes);
    else bytes.forEach((_, i) => { bytes[i] = Math.floor(Math.random() * 256); });
    return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  }

  function dateError(from, to) {
    if (!isIso(from) || !isIso(to)) return 'invalid_dates';
    if (from < todayIso()) return 'date_past';
    if (to <= from) return 'date_order';
    if (daysBetween(from, to) > 366) return 'too_long';
    return null;
  }

  /** Текст брони для WhatsApp: модель, даты, адрес доставки, комментарий и код заявки */
  function bookingMessage(code) {
    const { model, delivery } = state.booking;
    // «по 20 дек.» + точка в конце фразы → одна точка
    const lines = [t('wa.book', { model, from: niceDate(bookForm.from.value), to: niceDate(bookForm.to.value) }).replace(/\.\.$/, '.')];
    const combo = state.booking.combo;
    if (combo) {
      const dm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
      lines.push(t('wa.bookCombo', { list: combo.segments.map((s) => `${s.from === s.to ? dm(s.from) : `${dm(s.from)}–${dm(s.to)}`} ${s.model}`).join(', ') }));
    }
    const stay = bookForm.stay.value.trim();
    if (stay) lines.push(t('wa.bookPlace', { place: stay }));
    else if (delivery.length) lines.push(t('wa.bookDelivery'));
    const note = bookForm.message.value.trim();
    if (note) lines.push(t('wa.bookComment', { text: note }));
    lines.push('', t('wa.bookCode', { code: `JM-${code}` }));
    return lines.join('\n');
  }

  const messengerLink = (via, code, text) => (via === 'tg'
    ? `${TELEGRAM}?start=bk_${code}`
    : `https://wa.me/${WHATSAPP}?text=${encodeURIComponent(text)}`);

  function saveDraft(body) {
    try {
      fetch(`${API}/draft`, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
    } catch { /* без черновика бот прочитает текст как обычное сообщение */ }
  }

  function showSent({ via, code, href }) {
    $('#sent-text').textContent = t(via === 'tg' ? 'sent.tg' : 'sent.wa');
    $('#sent-code').textContent = t('sent.code', { code: `JM-${code}` });
    const again = $('#sent-again');
    again.href = href;
    again.className = `btn btn--block ${via === 'tg' ? 'btn--tg' : 'btn--wa'}`;
    again.textContent = t(via === 'tg' ? 'sent.againTg' : 'sent.againWa');
    bookForm.hidden = true;
    $('#book-sent').hidden = false;
  }

  function showPhoneBox(form, open) {
    const box = form && $('[data-phone-box]', form);
    const button = form && $('[data-phone-open]', form);
    if (!box || !button) return;
    box.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    button.hidden = open;
  }

  function bindPhoneToggle(form) {
    const button = form && $('[data-phone-open]', form);
    if (!button) return;
    button.addEventListener('click', () => {
      showPhoneBox(form, true);
      form.name?.focus();
    });
  }

  function bindMessengerBooking() {
    const links = [...bookForm.querySelectorAll('[data-send]')];
    if (!links.length) return;
    bindPhoneToggle(bookForm);
    links.forEach((a) => a.addEventListener('click', (e) => {
      const via = a.dataset.send;
      const from = bookForm.from.value;
      const to = bookForm.to.value;
      const error = dateError(from, to);
      if (error || bookForm.website.value) {
        e.preventDefault();
        if (error) setStatus(bookForm, t(`err.${error}`), 'error');
        return;
      }
      // Ссылку ставим здесь же, до перехода: браузер откроет её в новой вкладке сам
      state.booking.code ||= newCode();
      const { code } = state.booking;
      const href = messengerLink(via, code, bookingMessage(code));
      a.href = href;
      saveDraft({
        code, via,
        type: state.booking.type,
        model: state.booking.model,
        from, to,
        delivery: state.booking.delivery,
        stay: bookForm.stay.value,
        message: bookForm.message.value,
        // Клиент оставил «Бронировать комбо» — сервер посчитает план заново и положит в заявку
        combo: Boolean(state.booking.combo),
        lang: state.lang,
        refs: REFS,
        website: bookForm.website.value
      });
      state.booking.sent = { via, code, href };
      setStatus(bookForm, '');
      setTimeout(() => showSent(state.booking.sent), 0);
    }));
  }

  /** Форма «Связаться с нами» на сайте с ботом: WhatsApp — готовый текст, Telegram — черновик с кодом */
  function bindContactMessengers(form) {
    const links = [...form.querySelectorAll('[data-contact-send]')];
    if (!links.length) return;
    bindPhoneToggle(form);
    links.forEach((a) => a.addEventListener('click', (e) => {
      const via = a.dataset.contactSend;
      const text = form.message.value.trim();
      if (form.website.value) { e.preventDefault(); return; }
      if (via === 'wa') {
        a.href = waLink(text || t('wa.general'));
        return;
      }
      if (!text) {
        a.href = tgLink();
        return;
      }
      const code = newCode();
      a.href = `${TELEGRAM}?start=bk_${code}`;
      saveDraft({ code, via: 'tg', kind: 'question', message: text, lang: state.lang, refs: REFS, website: form.website.value });
    }));
  }

  /* ------------------------------------------------------- Форма контакта */

  function bindContact() {
    const form = $('#contact-form');
    if (!form) return;
    bindContactMessengers(form);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const phoneBox = $('[data-phone-box]', form);
      if (phoneBox && phoneBox.hidden) return;
      const button = $('button[type="submit"]', form);
      if (!form.message.value.trim()) return setStatus(form, t('err.message_required'), 'error');
      button.disabled = true;
      setStatus(form, t('form.sending'));
      try {
        await api('/request', {
          name: form.name.value,
          phone: form.phone.value,
          email: form.email.value,
          message: form.message.value,
          lang: state.lang,
          refs: REFS,
          website: form.website.value,
          ms: Date.now() - PAGE_OPENED_AT
        });
        form.reset();
        setStatus(form, t('form.thanks'), 'ok');
      } catch (err) {
        setStatus(form, errorText(err, 'form.fail'), 'error');
      } finally {
        button.disabled = false;
      }
    });
  }

  /* -------------------------------------------- Анимации и карусели (classic) */

  // Блоки с data-reveal плавно появляются, когда доходят до экрана; карточки
  // в одном ряду — друг за другом
  function bindReveal() {
    const items = document.querySelectorAll('[data-reveal]');
    window.__reveal = true;
    if (!items.length) return;
    if (!('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      items.forEach((el) => el.classList.add('is-in'));
      return;
    }
    document.querySelectorAll('.cl-slider__track, .cl-grid').forEach((row) => {
      [...row.children].forEach((el, i) => el.style.setProperty('--delay', `${Math.min(i, 6) * 0.08}s`));
    });
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-in');
        observer.unobserve(entry.target);
      }
    }, { rootMargin: '0px 0px 15% 0px', threshold: 0 });
    items.forEach((el) => observer.observe(el));
  }

  // Карусели: стрелки листают примерно на ширину экрана; счётчик «1 / 6»; у правого края —
  // затемнение со стрелкой, пока есть что листать; на телефоне лента один раз «вздрагивает»,
  // чтобы было видно, что её можно листать пальцем
  function bindSliders() {
    const sliders = [...document.querySelectorAll('[data-slider]')];
    sliders.forEach((slider) => {
      const track = $('.cl-slider__track', slider);
      const prev = $('[data-slide="-1"]', slider);
      const next = $('[data-slide="1"]', slider);
      const cards = track.children.length;
      const count = document.createElement('div');
      count.className = 'cl-slider__count';
      count.setAttribute('aria-hidden', 'true');
      slider.append(count);
      const update = () => {
        const end = track.scrollLeft + track.clientWidth >= track.scrollWidth - 8;
        prev.disabled = track.scrollLeft < 8;
        next.disabled = end;
        slider.classList.toggle('is-end', end);
        const first = track.children[0];
        const step = first ? first.getBoundingClientRect().width + parseFloat(getComputedStyle(track).columnGap || '0') : 0;
        const at = step ? Math.min(cards, Math.round(track.scrollLeft / step) + 1) : 1;
        count.textContent = `${end ? cards : at} / ${cards}`;
        count.hidden = track.scrollWidth <= track.clientWidth + 8;
      };
      slider.addEventListener('click', (e) => {
        const arrow = e.target.closest('[data-slide]');
        if (arrow) track.scrollBy({ left: Number(arrow.dataset.slide) * track.clientWidth * 0.8, behavior: 'smooth' });
      });
      track.addEventListener('scroll', update, { passive: true });
      window.addEventListener('resize', update);
      update();
    });
    // «Вздрагивание» — только на сенсорном экране, один раз за посещение, у первой ленты на экране
    let nudged = false;
    try { nudged = sessionStorage.getItem('jm_nudge') === '1'; } catch { nudged = false; }
    if (nudged || !sliders.length || !('IntersectionObserver' in window)) return;
    if (!matchMedia('(hover: none)').matches || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const seen = new IntersectionObserver((entries) => {
      const hit = entries.find((e) => e.isIntersecting);
      if (!hit || nudged) return;
      const track = $('.cl-slider__track', hit.target);
      if (!track || track.scrollLeft > 8 || track.scrollWidth <= track.clientWidth + 8) return;
      nudged = true;
      seen.disconnect();
      try { sessionStorage.setItem('jm_nudge', '1'); } catch { /* только это посещение */ }
      setTimeout(() => {
        track.classList.add('is-nudge');
        track.addEventListener('animationend', () => track.classList.remove('is-nudge'), { once: true });
      }, 500);
    }, { threshold: 0.6 });
    sliders.forEach((slider) => seen.observe(slider));
  }

  // Подсказка «⬇ Ещё 3 скутера»: внизу экрана, пока в списке (результаты подбора, раздел)
  // есть карточки ниже экрана. Нажатие — к первой из них; дошли до конца — подсказка прячется
  function bindMoreHint() {
    const hint = document.createElement('button');
    hint.type = 'button';
    hint.className = 'more-hint';
    hint.hidden = true;
    document.body.append(hint);
    let target = null;
    let frame = 0;
    const update = () => {
      frame = 0;
      const vh = window.innerHeight;
      target = null;
      let below = [];
      let type = '';
      for (const list of document.querySelectorAll('[data-more-list]')) {
        if (list.closest('[hidden]') || !list.offsetParent) continue;
        const r = list.getBoundingClientRect();
        // Список должен уже начаться на экране
        if (r.top > vh - 120 || r.bottom < 0) continue;
        below = [...list.querySelectorAll('.cl-card, .vcard')].filter((c) => !c.closest('[hidden]') && c.getBoundingClientRect().top > vh - 70);
        if (below.length) { type = list.dataset.type || ''; break; }
      }
      // Полоса «Ещё N заняты — ниже ↓» уже на экране — она говорит то же самое
      const bar = document.getElementById('results-busybar');
      const br = bar && !bar.hidden ? bar.getBoundingClientRect() : null;
      const barSeen = br && br.top < vh && br.bottom > 0;
      if (!below.length || barSeen || document.querySelector('dialog[open]')) { hint.hidden = true; return; }
      target = below[0];
      const n = below.length;
      hint.textContent = `⬇ ${t('more.hint', type ? { count: countText(type, n), n, noun: nounOf(type, n) } : { count: n, n, noun: '' }).trim()}`;
      hint.hidden = false;
    };
    const later = () => { if (!frame) frame = requestAnimationFrame(update); };
    hint.addEventListener('click', () => {
      if (!target) return;
      const top = target.getBoundingClientRect().top + window.scrollY - 90;
      window.scrollTo({ top, behavior: 'smooth' });
    });
    window.addEventListener('scroll', later, { passive: true });
    window.addEventListener('resize', later);
    window.addEventListener('jm:more', () => setTimeout(later, 50));
    later();
  }

  // Фото на странице модели: стрелки, миниатюры, счётчик, клавиши ← →.
  // Листать пальцем можно и без скрипта — это обычная прокрутка с прилипанием
  function bindGalleries() {
    document.querySelectorAll('[data-gallery]').forEach((gallery) => {
      const track = $('.gal__track', gallery);
      const slides = track.children.length;
      const thumbs = [...gallery.querySelectorAll('[data-gal-to]')];
      const row = $('.gal__thumbs', gallery);
      const prev = $('[data-gal="-1"]', gallery);
      const next = $('[data-gal="1"]', gallery);
      const count = $('.gal__count b', gallery);
      let current = 0;

      const show = (index) => {
        const i = Math.max(0, Math.min(slides - 1, index));
        track.scrollTo({ left: i * track.clientWidth, behavior: 'smooth' });
      };
      const mark = () => {
        const i = Math.max(0, Math.min(slides - 1, Math.round(track.scrollLeft / track.clientWidth)));
        if (i === current) return;
        current = i;
        count.textContent = i + 1;
        prev.disabled = i === 0;
        next.disabled = i === slides - 1;
        thumbs.forEach((thumb, j) => {
          thumb.classList.toggle('is-active', j === i);
          if (j === i) thumb.setAttribute('aria-current', 'true');
          else thumb.removeAttribute('aria-current');
        });
        // Активная миниатюра — посередине ряда
        const thumb = thumbs[i];
        if (thumb) row.scrollTo({ left: thumb.offsetLeft - (row.clientWidth - thumb.offsetWidth) / 2, behavior: 'smooth' });
      };

      let frame = 0;
      track.addEventListener('scroll', () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(mark);
      }, { passive: true });
      prev.addEventListener('click', () => show(current - 1));
      next.addEventListener('click', () => show(current + 1));
      row.addEventListener('click', (e) => {
        const thumb = e.target.closest('[data-gal-to]');
        if (thumb) show(Number(thumb.dataset.galTo));
      });
      track.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        show(current + (e.key === 'ArrowRight' ? 1 : -1));
      });
      // При повороте экрана остаёмся на том же кадре
      window.addEventListener('resize', () => track.scrollTo({ left: current * track.clientWidth }));
    });
  }

  bindHeader();
  bindSearch();
  bindCalc();
  bindBooking();
  bindContact();
  bindReveal();
  bindSliders();
  bindMoreHint();
  bindGalleries();
  loadCatalog();
})();
