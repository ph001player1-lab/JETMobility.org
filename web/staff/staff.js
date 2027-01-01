/**
 * ============================================================================
 * Jet Mobility Staff — сайт сотрудников
 * ============================================================================
 * Экраны: вход (почта → код) и вкладки: Overview, Fleet, Journal (рабочая
 * группа WhatsApp — journal.js), Calendar, Requests, Website (фото и описания
 * моделей для сайта — менять могут роли Editor/Admin) и Server (нагрузка и
 * трафик сервера — только Admin, рисует cockpit.js).
 * Роль (Admin / Editor / Viewer) и её права приходят с сервера в /api/staff/me.
 * Данные: GET /api/staff/fleet (снимок Автопроката, обновляется на сервере
 * раз в 10 минут), GET /api/staff/requests, GET /api/staff/models.
 * Время показываем по Бангкоку. Языки: английский, русский, тайский
 * (тексты — i18n.<язык>.js, грузит lang.js; по умолчанию язык браузера, иначе английский).
 * ============================================================================
 */
(() => {
  'use strict';

  const API = '/api/staff';
  const TZ = 'Asia/Bangkok';
  const TZ_OFFSET_MS = 7 * 3600 * 1000; // Таиланд без перехода на летнее время
  const DAY_MS = 86400000;
  const REFRESH_MS = 2 * 60 * 1000;
  // Приборы вкладки «Сервер» — каждые 10 секунд, пока она открыта
  const SERVER_REFRESH_MS = 10 * 1000;

  /* ---------------------------------------------------------------- Языки */

  const I18N = window.STAFF_I18N;
  const LANG_KEY = 'jr_staff_lang';
  // Портал — на трёх языках; бирманский пока в архиве (тексты в i18n.my.js остаются, в переключателе его нет)
  const LANG_NAMES = { en: 'English', ru: 'Русский', th: 'ไทย' };
  const LANG_SHORT = { en: 'EN', ru: 'RU', th: 'ไทย' };
  // Тайская локаль — с обычным календарём (по умолчанию в ней буддийский год);
  // бирманская — с привычными цифрами 0–9 (по умолчанию в ней бирманские ၀–၉)
  const LOCALES = { en: 'en-GB', ru: 'ru-RU', th: 'th-TH-u-ca-gregory', my: 'my-MM-u-nu-latn' };

  /** Язык выбран в lang.js: выбранный раньше → язык браузера (если он из трёх) → английский */
  function detectLang() {
    const code = window.STAFF_LANG;
    // Словарь языка не загрузился (сеть) — английский
    return LANG_NAMES[code] && I18N[code] ? code : 'en';
  }

  let lang = detectLang();

  /** Текст по ключу; {name} заменяются значениями params (без экранирования) */
  function t(key, params = {}) {
    const text = I18N[lang][key] ?? I18N.en[key] ?? key;
    return String(text).replace(/\{(\w+)\}/g, (m, name) => (name in params ? params[name] : m));
  }

  /** Число с нужной формой слова: tn('n.days', 3) → «3 дня» */
  function tn(key, n) {
    const forms = I18N[lang][key] || I18N.en[key];
    return (forms[new Intl.PluralRules(LOCALES[lang]).select(n)] || forms.other).replace('{n}', n);
  }

  /** Подписи, которые читаются на текущем языке при каждом обращении */
  const labels = (prefix, keys) => Object.defineProperties({}, Object.fromEntries(
    keys.map((key) => [key, { enumerable: true, get: () => t(`${prefix}.${key}`) }])));

  const TYPES = labels('types', ['scooter', 'motorcycle', 'car']);
  const TYPE_ONE = labels('type', ['scooter', 'motorcycle', 'car']);
  const STATUS = labels('status', ['free', 'rent', 'reserve', 'service']);
  const CHANNELS = { telegram: 'Telegram', whatsapp: 'WhatsApp', get site() { return t('channel.site'); }, get agent() { return t('channel.agent'); } };
  const LANGS = { en: '🇬🇧 EN', ru: '🇷🇺 RU', th: '🇹🇭 TH', zh: '🇨🇳 ZH' };
  const ERRORS = labels('err', [
    'invalid_email', 'invalid_code', 'too_many_attempts', 'wait_a_minute', 'too_many_codes', 'too_many_requests',
    'mail_not_configured', 'mail_failed', 'no_access', 'read_only', 'model_not_found', 'bad_image', 'image_required',
    'too_many_uploads', 'body_too_large', 'unknown_photo', 'too_many_photos', 'sheets_not_configured',
    'admin_only', 'invalid_settings', 'no_section_access', 'spec_conflict'
  ]);

  const ICONS = {
    overview: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z"/></svg>',
    fleet: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18.92 6.01A1.5 1.5 0 0 0 17.5 5h-11c-.66 0-1.21.42-1.42 1.01L3 12v8a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1v-1h12v1a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1v-8l-2.08-5.99zM6.5 16a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm11 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zM5 11l1.5-4.5h11L19 11H5z"/></svg>',
    calendar: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19 4h-1V2h-2v2H8V2H6v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 16H5V10h14v10zM7 12h5v5H7z"/></svg>',
    requests: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zM6 9h12v2H6V9zm8 5H6v-2h8v2zm4-6H6V6h12v2z"/></svg>',
    site: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M21 19V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2zM8.5 13.5l2.5 3 3.5-4.5 4.5 6H5l3.5-4.5z"/></svg>',
    server: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 4a10 10 0 0 0-8.66 15h17.32A10 10 0 0 0 12 4zm0 2a8 8 0 0 1 7.42 11H4.58A8 8 0 0 1 12 6zm-1 1.5v2h2v-2h-2zM6.4 9.2 5 10.6l1.4 1.4 1.4-1.4-1.4-1.4zm11.2 0-4.47 4.47a2 2 0 1 0 1.41 1.41L19 10.6l-1.4-1.4z"/></svg>'
  };
  ICONS.scheme = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M5 3a3 3 0 0 1 1 5.83V11h6a1 1 0 0 1 1 1v3.17A3 3 0 1 1 11 18c0-1.3.84-2.4 2-2.83V13H6v2.17a3 3 0 1 1-2 0V8.83A3 3 0 0 1 5 3zm14 0a3 3 0 0 1 1 5.83V12h-2V8.83A3 3 0 0 1 19 3zM5 5a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm14 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2zM5 17a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm9 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2z"/></svg>';
  ICONS.journal = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zM7 7h10v2H7V7zm0 4h10v2H7v-2zm0 4h7v2H7v-2z"/></svg>';
  ICONS.install = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M17 1H7a2 2 0 0 0-2 2v18a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V3a2 2 0 0 0-2-2zm0 18H7V5h10v14zm-4-7V7h-2v5H8l4 4 4-4h-3z"/></svg>';
  // Значок «Поделиться» Safari — для подсказки на iPhone
  const SHARE_ICON = '<svg class="install__share" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2 7.5 6.5l1.4 1.4L11 5.8V15h2V5.8l2.1 2.1 1.4-1.4L12 2zM5 10v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V10h-3v2h1v8H7v-8h1v-2H5z"/></svg>';
  ICONS.more = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm6 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm6 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4z"/></svg>';
  ICONS.access = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 1 3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm0 6a3 3 0 1 1 0 6 3 3 0 0 1 0-6zm5.4 10.4A7.06 7.06 0 0 1 12 20.9a7.06 7.06 0 0 1-5.4-3.5c.03-1.8 3.6-2.8 5.4-2.8s5.37 1 5.4 2.8z"/></svg>';
  ICONS.finance = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M11.8 10.9c-2.27-.59-3-1.2-3-2.15 0-1.09 1.01-1.85 2.7-1.85 1.78 0 2.44.85 2.5 2.1h2.21c-.07-1.72-1.12-3.3-3.21-3.81V3h-3v2.16c-1.94.42-3.5 1.68-3.5 3.61 0 2.31 1.91 3.46 4.7 4.13 2.5.6 3 1.48 3 2.41 0 .69-.49 1.79-2.7 1.79-2.06 0-2.87-.92-2.98-2.1h-2.2c.12 2.19 1.76 3.42 3.68 3.83V21h3v-2.15c1.95-.37 3.5-1.5 3.5-3.55 0-2.84-2.43-3.81-4.7-4.4z"/></svg>';
  ICONS.crm = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M16 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm-8 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5C15 14.17 10.33 13 8 13zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z"/></svg>';
  ICONS.marketing = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18 11v2h4v-2h-4zm-2 6.61c.96.71 2.21 1.65 3.2 2.39.4-.53.8-1.07 1.2-1.6-.99-.74-2.24-1.68-3.2-2.4-.4.54-.8 1.08-1.2 1.61zM20.4 5.6c-.4-.53-.8-1.07-1.2-1.6-.99.74-2.24 1.68-3.2 2.4.4.53.8 1.07 1.2 1.6.96-.72 2.21-1.65 3.2-2.4zM4 9c-1.1 0-2 .9-2 2v2c0 1.1.9 2 2 2h1v4h2v-4h1l5 3V6L8 9H4zm11.5 3c0-1.33-.58-2.53-1.5-3.35v6.69c.92-.81 1.5-2.01 1.5-3.34z"/></svg>';
  ICONS.price = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M21.41 11.58l-9-9A2 2 0 0 0 11 2H4a2 2 0 0 0-2 2v7c0 .55.22 1.05.59 1.42l9 9c.36.36.86.58 1.41.58s1.05-.22 1.41-.59l7-7c.37-.36.59-.86.59-1.41s-.23-1.06-.59-1.42zM5.5 7A1.5 1.5 0 1 1 7 5.5 1.5 1.5 0 0 1 5.5 7z"/></svg>';
  // «Ошибки и предложения» — жук; значок вкладки цветной, чтобы был заметнее других (staff.css)
  ICONS.tickets = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M20 8h-2.81a5.98 5.98 0 0 0-1.82-1.96L17 4.41 15.59 3l-2.17 2.17a6.02 6.02 0 0 0-2.83 0L8.41 3 7 4.41l1.62 1.63A5.98 5.98 0 0 0 6.81 8H4v2h2.09A6.3 6.3 0 0 0 6 11v1H4v2h2v1c0 .34.04.67.09 1H4v2h2.81A5.99 5.99 0 0 0 12 21a5.99 5.99 0 0 0 5.19-3H20v-2h-2.09c.05-.33.09-.66.09-1v-1h2v-2h-2v-1c0-.34-.04-.67-.09-1H20V8zm-6 8h-4v-2h4v2zm0-4h-4v-2h4v2z"/></svg>';
  ICONS.cabinet = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M20 6h-4V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2zm-6 0h-4V4h4v2z"/></svg>';
  // «Кабинет» — первым: у агента это главная вкладка
  // «Сайт» (фото и описания моделей) переехал в карточку техники во вкладке «Парк»
  ICONS.invest = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M16 6l2.29 2.29-4.88 4.88-4-4L2 16.59 3.41 18l6-6 4 4 6.3-6.29L22 12V6h-6z"/></svg>';
  ICONS.settings = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19.14 12.94a7.07 7.07 0 0 0 .05-.94 7.07 7.07 0 0 0-.05-.94l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.61-.22l-2.39.96a7.03 7.03 0 0 0-1.62-.94l-.36-2.54A.5.5 0 0 0 13.9 2h-3.8a.5.5 0 0 0-.49.42l-.36 2.54c-.59.24-1.13.56-1.62.94l-2.39-.96a.5.5 0 0 0-.61.22L2.71 8.48a.5.5 0 0 0 .12.64l2.03 1.58a7.07 7.07 0 0 0 0 1.88l-2.03 1.58a.5.5 0 0 0-.12.64l1.92 3.32c.13.22.39.3.61.22l2.39-.96c.49.38 1.03.7 1.62.94l.36 2.54c.05.24.25.42.49.42h3.8c.24 0 .45-.18.49-.42l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.48 0 .61-.22l1.92-3.32a.5.5 0 0 0-.12-.64l-2.03-1.58zM12 15.5A3.5 3.5 0 1 1 12 8.5a3.5 3.5 0 0 1 0 7z"/></svg>';
  ICONS.docs = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm-1 7V3.5L18.5 9H13zM8 13h8v2H8v-2zm0 4h8v2H8v-2zm0-8h3v2H8V9z"/></svg>';
  ICONS.ops = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 5h2v2H3V5zm4 0h14v2H7V5zM3 11h2v2H3v-2zm4 0h14v2H7v-2zm-4 6h2v2H3v-2zm4 0h14v2H7v-2z"/></svg>';
  ICONS.game = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M21 6H3a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h18a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2zm-10 7H8v3H6v-3H3v-2h3V8h2v3h3v2zm4.5 2a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm4-3a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z"/></svg>';
  // бейдж сотрудника — не путать с «CRM» (клиенты, две фигурки)
  ICONS.team = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M20 7h-5V4c0-1.1-.9-2-2-2h-2c-1.1 0-2 .9-2 2v3H4c-1.1 0-2 .9-2 2v11c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V9c0-1.1-.9-2-2-2zM9 12c.83 0 1.5.67 1.5 1.5S9.83 15 9 15s-1.5-.67-1.5-1.5S8.17 12 9 12zm3 6H6v-.43c0-.6.36-1.15.92-1.39.64-.28 1.34-.43 2.08-.43s1.44.15 2.08.43c.55.24.92.78.92 1.39V18zm1-9h-2V4h2v5zm5 7.5h-4V15h4v1.5zm0-3h-4V12h4v1.5z"/></svg>';
  // грузовичок — «🚚 Логистика» (отчёт Диспетчера по курьерам)
  ICONS.logistics = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M20 8h-3V4H3c-1.1 0-2 .9-2 2v11h2c0 1.66 1.34 3 3 3s3-1.34 3-3h6c0 1.66 1.34 3 3 3s3-1.34 3-3h2v-5l-3-4zM6 18.5c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm13.5-9 1.96 2.5H17V9.5h2.5zM18 18.5c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5z"/></svg>';
  // лупа — «🔎 Аналитик» (ИИ-бот ⑦: сверка портала, группы и Автопроката)
  ICONS.analyst = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14zm-2.5-4h1.5v2H7v-2zm2-3h1.5v5H9V7zm2 2h1.5v3H11V9z"/></svg>';
  // «💬 Переписки» (раньше «Боты» и «Диалоги»): два облачка
  ICONS.bots = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M21 6h-2v9H6v2c0 .55.45 1 1 1h11l4 4V7c0-.55-.45-1-1-1zm-4 6V3c0-.55-.45-1-1-1H3c-.55 0-1 .45-1 1v14l4-4h10c.55 0 1-.45 1-1z"/></svg>';
  ICONS.service = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M22.7 19l-9.1-9.1c.9-2.3.4-5-1.5-6.9-2-2-5-2.4-7.4-1.3L9 6 6 9 1.6 4.7C.4 7.1.9 10.1 2.9 12.1c1.9 1.9 4.6 2.4 6.9 1.5l9.1 9.1c.4.4 1 .4 1.4 0l2.3-2.3c.5-.4.5-1.1.1-1.4z"/></svg>';
  // книга — «📚 Правила компании»
  ICONS.rules = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zM9 4h2v5l-1-.75L9 9V4zm9 16H6V4h1v9l3-2.25L13 13V4h5v16z"/></svg>';
  // домик — «🏠 Мой день» (менеджер, механик) и «🏠 Мой маршрут» (курьер): свой рабочий экран
  ICONS.home = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8h5z"/></svg>';
  // экран на ножке — «📺 ТВ» (табло из офиса)
  ICONS.board = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M21 3H3a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h6v2H7v2h10v-2h-2v-2h6a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm0 13H3V5h18v11zM5 7h4v7H5V7zm5 0h4v5h-4V7zm5 0h4v3h-4V7z"/></svg>';
  // круг с лучом — «🧭 Пульт» (диспетчерский экран: владелец и админ)
  ICONS.pult = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 1 0 10 10h-2a8 8 0 1 1-8-8v3a5 5 0 1 0 5 5h-2a3 3 0 1 1-3-3v3l7.800-7.800A10 10 0 0 0 12 2z"/></svg>';
  const ALL_TABS = ['home', 'cabinet', 'invest', 'overview', 'pult', 'board', 'fleet', 'price', 'journal', 'calendar', 'requests', 'service', 'docs', 'ops', 'crm', 'marketing', 'game', 'finance', 'bots', 'team', 'logistics', 'analyst', 'scheme', 'server', 'rules', 'settings', 'access', 'tickets', 'factory'];
  // Экраны без кнопки в полосе вкладок: «🏭 Завод» открывается из «Обзора» (на нём и подсвечена вкладка)
  const NO_BUTTON = { factory: 'overview' };
  // Внизу на телефоне помещается 6 кнопок; если вкладок больше — последние уходят в «Ещё»
  const BOTTOM_MAX = 6;
  // Главные кнопки внизу по роли — первыми (остальные по общему порядку, лишние — в «Ещё»)
  // Механик: «🔧 Сервис», за ней календарь; у кого есть свой экран «🏠 Мой день» — он самый первый
  const BOTTOM_FIRST = { manager: ['requests', 'fleet', 'calendar', 'ops'], mechanic: ['service', 'calendar'] };
  // «Ещё» на телефоне: если спрятанных вкладок много (у владельца и админа — около 20), они идут
  // плитками по группам, а окно прокручивается — иначе список не помещается на экран
  const MORE_GROUPS = [
    ['sales', ['home', 'pult', 'board', 'requests', 'crm', 'ops', 'docs', 'price', 'marketing', 'cabinet']],
    ['fleet', ['overview', 'fleet', 'calendar', 'service', 'logistics', 'journal']],
    ['money', ['finance', 'invest']],
    ['team', ['team', 'analyst', 'bots', 'game', 'rules']],
    ['system', ['settings', 'access', 'scheme', 'server', 'tickets']]
  ];
  const MORE_FLAT_MAX = 6;
  // Вкладка видна, если у роли есть хотя бы одно из этих прав (настраивает админ на вкладке «Доступы»)
  const TAB_PERMISSION = {
    overview: ['overview.view'], fleet: ['fleet.view'], price: ['price.view'], calendar: ['calendar.view'], requests: ['requests.view'],
    // «🔧 Сервис» — заявки механику: ведёт механик («меняет»), менеджер смотрит и ставит заявки
    service: ['service.view', 'service.edit'],
    journal: ['journal.view', 'timesheet.view', 'reconcile.view', 'whatsapp.view'],
    crm: ['crm.view'], marketing: ['marketing.view'], finance: ['finance.view'], site: ['site.view'], server: ['server.view'], access: ['access.admin'],
    // «Схема» — весь проект картой метро с живыми счётчиками (владелец и админ)
    scheme: ['server.view'],
    // «Настройки» (связь, домены, ключи, оплаты сервисов, модель ИИ) — админ; владелец видит только контакты сайта
    settings: ['access.admin', 'site.contacts'],
    // «Документы»: договоры, акты, квитанции
    docs: ['docs.view', 'docs.edit'],
    tickets: ['tickets.view'],
    // «Операции»: кто проводит «＋ Операция» или меняет статусы в «Парке»
    ops: ['op_booking.edit', 'op_issue.edit', 'op_return.edit', 'op_extend.edit', 'op_service.edit', 'op_money.edit', 'fleet.edit'],
    // «Игра» — всем: мир компании и рабочее место своей роли (целиком, с журналом — владелец и админ)
    game: [],
    // «💬 Переписки» (id 'bots'): все переписки с клиентами — «Боты» (владелец и админ);
    // внутри «Без заявки» — воронка, причины ухода, разбор ИИ — раздел «Диалоги»
    bots: ['bots.view', 'dialogs.view'],
    // «👥 Персонал» — все сотрудники (люди, ИИ, скрипт): статусы и модели ИИ — только владелец и админ (по роли)
    team: [],
    // «🚚 Логистика» — отчёт Диспетчера ⑥ по курьерам (владелец и админ, позже — помощник Логист)
    logistics: [],
    // «🏭 Завод» — весь бизнес одной схемой (владелец и админ), вход из «Обзора»
    factory: [],
    // «📺 ТВ» — табло из офиса с нажимаемыми карточками (владелец, админ, менеджер)
    board: [],
    // «🔎 Аналитик» — журнал, вопросы и план ИИ-бота ⑦ (владелец и админ)
    analyst: [],
    // «📚 Правила компании» — читают все сотрудники и агенты (кроме инвесторов), меняют владелец и админ
    rules: [],
    // «Кабинет» — по привязке к источнику агента (не по роли) или просмотр из «Маркетинга»
    cabinet: [],
    // «Инвестор» — у кого в «Доступах» есть доля, или просмотр владельцем/админом
    invest: [],
    // «🏠 Мой день» — по роли (сервер: user.home — manager, service или delivery)
    home: []
  };
  const can = (perm) => Boolean(state.user?.permissions?.includes(perm));
  /** Роль «Гость»: только посмотреть — свои четыре раздела, без заявок, правил, помощника и операций (guest.js) */
  const isGuest = () => Boolean(state.user?.guest);
  /** Механик — роль «Работник сервиса» или любая роль, где «🔧 Сервис: меняет» (кроме владельца и админа) */
  const isMechanic = () => Boolean(state.user) && (state.user.role === 'service' || (can('service.edit') && !['owner', 'admin'].includes(state.user.role)));
  /** Главные кнопки внизу — первыми по роли */
  const bottomFirst = () => {
    const list = isMechanic() ? BOTTOM_FIRST.mechanic : BOTTOM_FIRST[state.user?.role] || [];
    return state.user?.home ? ['home', ...list.filter((id) => id !== 'home')] : list;
  };
  /** Вкладки, доступные роли вошедшего сотрудника */
  const cabinetVisible = () => Boolean(state.user?.sourceId || state.cabinetPreview);
  const investVisible = () => Boolean(state.user?.investor || state.investorPreview);
  // «Заявки» — всем: у каждого есть свои внутренние заявки (клиентские — по правам)
  // «Игра» — у всех, кому админ не выключил её в «Доступах»
  const gameOn = () => Boolean(state.user) && state.user.game !== false;
  /*
   * «Игра» на телефоне — на весь экран и горизонтально (Android поворачивает сам; на iPhone — подсказка
   * повернуть). Кнопка игры (🎮/✕) — войти и выйти. Из игры в раздел портала — с кнопкой «← В игру».
   */
  const gameFull = { on: false };
  function isPhone() {
    try { return window.matchMedia('(pointer: coarse)').matches && Math.min(window.screen.width, window.screen.height) < 600; } catch { return false; }
  }
  /** Узкий экран (телефон, узкое окно): «Заявки» и «Сервис» — мини-CRM вместо доски со столбцами */
  const NARROW = '(max-width: 699.98px)';
  const isNarrow = () => { try { return window.matchMedia(NARROW).matches; } catch { return false; } };
  try {
    window.matchMedia(NARROW).addEventListener('change', () => { if (state.user && (state.tab === 'requests' || state.tab === 'service')) render(); });
  } catch { /* старый браузер — вид поменяется при следующей отрисовке */ }
  function lockLandscape() {
    try { const p = window.screen.orientation && window.screen.orientation.lock && window.screen.orientation.lock('landscape'); if (p && p.catch) p.catch(() => {}); } catch { /* нельзя — подскажем повернуть */ }
  }
  function enterGameFull() {
    gameFull.on = true;
    const el = document.documentElement;
    if (!document.fullscreenElement && el.requestFullscreen) el.requestFullscreen({ navigationUI: 'hide' }).then(lockLandscape).catch(() => {});
    else lockLandscape();
  }
  function exitGameFull() {
    gameFull.on = false;
    try { window.screen.orientation?.unlock?.(); } catch { /* не было блокировки */ }
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
  }
  /** ✕ в стопке кнопок: выйти из игры туда, откуда пришли */
  function leaveGame() {
    exitGameFull();
    const back = state.beforeGame && state.beforeGame !== 'game' && tabs().some((x) => x.id === state.beforeGame) ? state.beforeGame : tabs().find((x) => x.id !== 'game')?.id;
    setTab(back || 'overview');
  }
  /** Кнопка игры (🎮 или ✕) и «← В игру» на других разделах */
  function syncGameDock() {
    const btn = document.getElementById('game-fab');
    const full = state.tab === 'game' && gameFull.on;
    if (btn && btn.dataset.full !== String(full)) {
      btn.dataset.full = String(full);
      btn.innerHTML = `${full ? '✕' : '🎮'} <span class="dock-btn__label">${esc(t(full ? 'gm.exit' : 'gm.mode'))}</span>`;
      btn.setAttribute('aria-label', t(full ? 'gm.exit' : 'gm.mode'));
    }
    document.body.classList.toggle('gm-full', full);
    let back = document.getElementById('gm-back');
    const show = Boolean(state.fromGame && state.tab !== 'game' && gameOn());
    if (show && !back) {
      back = document.createElement('div');
      back.id = 'gm-back';
      back.className = 'gm-back';
      back.innerHTML = `<button type="button" class="dock-btn gm-back__go" data-gm-back>🎮 ← ${esc(t('gm.back'))}</button><button type="button" class="gm-back__x" data-gm-backx aria-label="${esc(t('gm.backHide'))}">×</button>`;
      back.addEventListener('click', (e) => {
        if (e.target.closest('[data-gm-backx]')) { state.fromGame = false; syncGameDock(); return; }
        if (e.target.closest('[data-gm-back]')) setTab('game');
      });
      document.body.append(back);
    }
    if (back) back.hidden = !show;
  }
  const tabs = () => ALL_TABS.filter((id) => (!isGuest() || window.STAFF_GUEST.TABS.includes(id)) && (id === 'home' ? Boolean(state.user?.home) : id === 'cabinet' ? cabinetVisible() : id === 'invest' ? investVisible() : id === 'requests' ? Boolean(state.user) : id === 'rules' ? Boolean(state.user) && state.user.role !== 'investor' : id === 'game' ? gameOn() : id === 'team' || id === 'logistics' || id === 'analyst' || id === 'factory' || id === 'pult' ? ['owner', 'admin'].includes(state.user?.role) : id === 'board' ? ['owner', 'admin', 'manager'].includes(state.user?.role) : TAB_PERMISSION[id].some(can)))
    .map((id) => ({ id, title: tabTitle(id) }));
  /** У курьера свой экран называется «🏠 Мой маршрут» */
  const tabTitle = (id) => (id === 'home' && state.user?.home === 'delivery' ? t('tab.homeRoute') : t(`tab.${id}`));

  // Календарь по умолчанию — полгода вперёд с сегодня (масштаб как был на 60 днях: 24px на день),
  // а если есть запись дальше — до неё
  const CAL_DEFAULT_DAYS = 183;

  const state = {
    user: null,
    fleet: null,
    requests: [],
    tab: 'overview',
    filters: { q: '', type: 'all', status: 'all', investor: 'all' },
    // Свои даты: сколько дней (null — по умолчанию); calAll — «Вся история» (с самой ранней записи)
    calDays: null,
    calAll: false,
    // Календарь: с какого дня ('YYYY-MM-DD'; null — с сегодня), свои даты, занятость вне окна /fleet
    calStart: null,
    calCustom: false,
    calData: null,
    calLoading: null,
    calErr: null,
    reqFilter: 'all',
    // Заявки: список или доска по этапам; «мои» — только взятые мной
    // Заявки по умолчанию — доской (новый ключ: прежний выбор «списком» не мешает); выбор списка запоминается
    reqView: (() => { try { return localStorage.getItem('jr_req_view2') === 'list' ? 'list' : 'board'; } catch { return 'board'; } })(),
    // На телефоне: «Важное» (мини-CRM) или «Список»
    reqMine: false,
    expanded: new Set(),
    loginEmail: '',
    timer: null,
    // Вкладка Website: модели из листа Catalog и правка одной модели
    models: null,
    canEdit: false,
    editing: null,
    // Обзор: проблемы и брони впереди (считает сервер)
    dashboard: null,
    dashboardFailed: false,
    offline: false,
    problemCat: 'all',
    openCats: new Set(),
    // Вкладка «Сервер» (Admin)
    server: null,
    serverFailed: false,
    serverTimer: null,
    serverStatus: null,
    // Меню «Ещё» внизу на телефоне
    moreOpen: false,
    // Плашка «Установить на телефон»: показать подсказку, как установить вручную
    installHelp: false
  };

  const $ = (sel) => document.querySelector(sel);
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  /* ------------------------------------------------------------------ API */

  /* ------------------------------------------- Присутствие (для «Игры») */
  // Портал сообщает серверу: устройство (ПК или телефон), вкладка на экране или свёрнута, сколько секунд
  // назад трогали экран, какой раздел открыт и какая «＋ Операция» (вид и техника). Только в заголовке
  // своих запросов; если их не было 25 с — короткий «я здесь» раз в 30 с (пока вкладка на экране).
  // Что нажимали и что вводили — не отправляется. Сервер держит это в памяти (presence.js).
  // Минута без касаний — уже «не за компьютером»: первое касание после паузы сразу сообщаем серверу
  const PULSE_IDLE_MS = 60 * 1000;
  const pulse = {
    inputAt: Date.now(),
    sentAt: 0,
    op: null,
    timer: null,
    device: () => (window.matchMedia?.('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820 ? 'phone' : 'pc'),
    header(visible = !document.hidden) {
      pulse.sentAt = Date.now();
      const parts = [`d=${pulse.device()}`, `v=${visible ? 1 : 0}`, `i=${Math.round((Date.now() - pulse.inputAt) / 1000)}`];
      if (state.user && /^[a-z][a-z0-9_-]{0,23}$/.test(state.tab || '')) parts.push(`t=${state.tab}`);
      if (pulse.op?.kind) parts.push(`o=${pulse.op.kind}:${pulse.op.vehicleId || ''}`);
      return parts.join(';');
    },
    // «я здесь» — не чаще раза в 10 с (переход в операцию, вернулись к экрану после паузы)
    soon() {
      if (!state.user || document.hidden) return;
      clearTimeout(pulse.timer);
      pulse.timer = setTimeout(() => { api('/pulse', { method: 'POST' }).catch(() => {}); }, Math.max(0, 10000 - (Date.now() - pulse.sentAt)));
    },
    // раз в 30 с: портал давно ничего не спрашивал — напомнить, что вкладка открыта
    tick() {
      if (state.user && !document.hidden && Date.now() - pulse.sentAt > 25000) api('/pulse', { method: 'POST' }).catch(() => {});
    },
    setOp(ctx) {
      const next = ctx?.kind ? { kind: ctx.kind, vehicleId: ctx.vehicleId || null } : null;
      if (next?.kind === pulse.op?.kind && next?.vehicleId === pulse.op?.vehicleId) return;
      pulse.op = next;
      pulse.soon();
    }
  };
  const touched = () => {
    const idle = Date.now() - pulse.inputAt > PULSE_IDLE_MS;
    pulse.inputAt = Date.now();
    if (idle) pulse.soon();
  };
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(type, touched, { capture: true, passive: true });
  document.addEventListener('visibilitychange', () => {
    if (!state.user) return;
    // Свернули — сразу сказать «не на экране» (запрос дойдёт и при закрытии вкладки)
    if (document.hidden) fetch(`${API}/pulse`, { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-Staff-Pulse': pulse.header(false) }, body: '{}' }).catch(() => {});
    else pulse.soon();
  });
  // Игра опрашивает сервер сама — тот же заголовок
  window.STAFF_PULSE = { header: () => pulse.header() };

  async function api(path, options = {}) {
    const init = { credentials: 'same-origin', headers: { 'X-Staff-Pulse': pulse.header() } };
    if (options.body) {
      init.method = 'POST';
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    } else if (options.method) {
      init.method = options.method;
      if (options.method === 'POST') {
        init.headers['Content-Type'] = 'application/json';
        init.body = '{}';
      }
    }
    const response = await fetch(API + path, init);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const err = new Error(data.error || `HTTP ${response.status}`);
      err.status = response.status;
      err.code = data.error;
      err.data = data;
      throw err;
    }
    return data;
  }

  /* -------------------------------------------------------------- Форматы */

  let fmtDateTime, fmtTime, fmtDay, fmtWeekday, fmtMonth;
  /** Форматы дат на текущем языке */
  function setFormats() {
    const locale = LOCALES[lang];
    fmtDateTime = new Intl.DateTimeFormat(locale, { timeZone: TZ, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    fmtTime = new Intl.DateTimeFormat(locale, { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    fmtDay = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', day: '2-digit', month: 'short' });
    fmtWeekday = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: 'short' });
    fmtMonth = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'short' });
  }
  setFormats();
  const fmtMoney = new Intl.NumberFormat('en-US');

  const dateTime = (iso) => (iso ? fmtDateTime.format(new Date(iso)) : '—');
  const money = (n) => (n ? `${fmtMoney.format(n)} ฿` : '—');
  /** '2026-11-05' → '05 Nov' */
  const shortDate = (isoDate) => (isoDate ? fmtDay.format(new Date(`${isoDate}T00:00:00Z`)) : '—');
  const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);

  /** Начало сегодняшнего дня по Бангкоку (мс UTC) */
  function bangkokDayStart(ms = Date.now()) {
    return Math.floor((ms + TZ_OFFSET_MS) / DAY_MS) * DAY_MS - TZ_OFFSET_MS;
  }

  /**
   * Меньше суток — «через 5 ч»; дальше «завтра», «послезавтра», «через 4 дня» — дни
   * по календарю Бангкока, как считают люди: 01.11 при сегодняшнем 30.10 — «послезавтра»
   */
  function relative(iso) {
    const at = Date.parse(iso);
    const now = Date.now();
    const hours = Math.round((at - now) / 3600000);
    if (Math.abs(hours) < 1) return t('rel.withinHour');
    const days = Math.round((bangkokDayStart(at) - bangkokDayStart(now)) / DAY_MS);
    // Меньше суток — в часах («через 20 ч»), дальше — «завтра», «послезавтра», «через N дней»
    if (Math.abs(at - now) < DAY_MS) return hours > 0 ? t('rel.inHours', { n: hours }) : t('rel.hoursAgo', { n: -hours });
    if (days === 1) return t('rel.tomorrow');
    if (days === 2) return t('rel.dayAfter');
    if (days === -1) return t('rel.yesterday');
    if (days === -2) return t('rel.dayBefore');
    return t(days > 0 ? 'rel.in' : 'rel.ago', { days: tn('n.days', Math.abs(days)) });
  }

  const loadingBox = () => `<div class="empty">${esc(t('app.loading'))}</div>`;
  const nothingFound = () => `<div class="empty">${esc(t('empty.nothing'))}</div>`;

  /* ------------------------------------------------------ Выбор языка */

  /** Переключатели языка: в шапке коротко (EN · RU · ไทย), в подвале — полными названиями */
  function renderLangSwitches() {
    document.querySelectorAll('[data-langs]').forEach((box) => {
      const full = box.dataset.langs === 'full';
      box.setAttribute('aria-label', t('lang.label'));
      box.innerHTML = `${full ? `<span class="langs__label">🌐 ${esc(t('lang.label'))}:</span>` : ''}${Object.keys(LANG_NAMES).map((code) => `
        <button type="button" data-lang="${code}" lang="${code}" aria-pressed="${code === lang}"${full ? '' : ` title="${esc(LANG_NAMES[code])}"`}>${esc(full ? LANG_NAMES[code] : LANG_SHORT[code])}</button>`).join('')}`;
    });
  }

  /** Тексты из index.html: data-i18n — текст, data-i18n-ph — подсказка в поле, data-i18n-aria — подпись кнопки */
  function applyStatic() {
    document.documentElement.lang = lang;
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    document.querySelectorAll('[data-i18n-ph]').forEach((el) => { el.placeholder = t(el.dataset.i18nPh); });
    document.querySelectorAll('[data-i18n-aria]').forEach((el) => {
      el.setAttribute('aria-label', t(el.dataset.i18nAria));
      if (el.hasAttribute('title')) el.title = t(el.dataset.i18nAria);
    });
    renderLangSwitches();
  }

  let wantedLang = null;
  function setLang(code) {
    if (!LANG_NAMES[code]) return;
    wantedLang = code;
    try { localStorage.setItem(LANG_KEY, code); } catch { /* хранилище недоступно */ }
    if (code === lang) return;
    // Разделы с переводом через trRu (Финансы, Настройки, Маркетинг, CRM, Игра) собирают тексты
    // при загрузке — перезагружаем страницу (вкладка в адресе, откроется та же)
    if (state.user) { location.reload(); return; }
    // Экран входа — меняем на месте: словари нового языка догружает lang.js
    window.STAFF_LOAD_LANG(code, (ok) => {
      // Пока грузилось, выбрали другой язык — этот уже не нужен
      if (!ok || wantedLang !== code || state.user) return;
      lang = code;
      window.STAFF_USE_LANG(code);
      setFormats();
      applyStatic();
      if (!$('#code-form').hidden) renderCodeLead();
      resendText();
    });
  }

  /* ----------------------------------------------------------------- Вход */

  function showLogin(step = 'email', error = '') {
    // Сервер перестал узнавать вход — убираем с экрана входа кнопки портала, игры и строку помощника
    if (state.user) {
      // Только что вошли по коду, а следующий запрос уже без входа: браузер не сохранил cookie.
      // Объясняем, что сделать, и отмечаем у админа в «Доступах» (какой браузер)
      if (!error && state.signedInAt && Date.now() - state.signedInAt < 120000) {
        error = t('login.cookieLost');
        fetch(API + '/login-trouble', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: state.user.loginEmail || state.user.email }) }).catch(() => {});
      }
      state.user = null;
      state.signedInAt = 0;
      state.authNote = error;
      if (gameFull.on) exitGameFull();
      renderOpButton();
    } else if (!error && step === 'email') {
      error = state.authNote || '';   // другие запросы тоже вернулись «без входа» — объяснение не стираем
    }
    clearInterval(state.timer);
    clearInterval(state.alertTimer);
    showAttention(0);
    warn.data = null;
    showAlerts();
    $('#app').hidden = true;
    $('#login').hidden = false;
    $('#email-form').hidden = step !== 'email';
    $('#code-form').hidden = step !== 'code';
    setLoginError(error);
    if (step === 'email') $('#email').focus();
    if (step === 'code') {
      renderCodeLead();
      $('#code').value = '';
      $('#code').focus();
      startResendTimer();
    }
  }

  /** «Если у {email} есть доступ…» — почта жирным */
  function renderCodeLead() {
    const lead = $('#code-lead');
    const [before, after = ''] = t('login.checkLead').split('{email}');
    const email = document.createElement('b');
    email.textContent = state.loginEmail;
    lead.replaceChildren(before, email, after);
  }

  function setLoginError(message) {
    $('#login-error').hidden = !message;
    $('#login-error').textContent = message || '';
  }

  let resendLeft = 0;
  let resendTimer = null;
  const resendText = () => ($('#resend').textContent = resendLeft > 0 ? t('login.resendIn', { n: resendLeft }) : t('login.resend'));

  function startResendTimer() {
    const button = $('#resend');
    clearInterval(resendTimer);
    resendLeft = 60;
    button.disabled = true;
    resendText();
    resendTimer = setInterval(() => {
      resendLeft -= 1;
      if (resendLeft <= 0) {
        clearInterval(resendTimer);
        button.disabled = false;
      }
      resendText();
    }, 1000);
  }

  async function requestCode(email) {
    state.loginEmail = email.trim().toLowerCase();
    await api('/login', { body: { email: state.loginEmail, lang } });
    savePending(state.loginEmail);
  }

  // Отправленный код помним 10 минут: ярлык на телефоне может перезагрузить
  // страницу, пока сотрудник смотрит письмо, — тогда сразу открываем ввод кода
  const PENDING_KEY = 'jr_staff_pending_login';
  const PENDING_MS = 10 * 60 * 1000;

  function savePending(email) {
    try { localStorage.setItem(PENDING_KEY, JSON.stringify({ email, at: Date.now() })); } catch { /* хранилище недоступно */ }
  }

  function clearPending() {
    try { localStorage.removeItem(PENDING_KEY); } catch { /* хранилище недоступно */ }
  }

  function pendingEmail() {
    try {
      const saved = JSON.parse(localStorage.getItem(PENDING_KEY) || 'null');
      if (saved?.email && Date.now() - saved.at < PENDING_MS) return saved.email;
    } catch { /* хранилище недоступно */ }
    clearPending();
    return '';
  }

  function withBusy(form, fn) {
    return async (event) => {
      event.preventDefault();
      const button = form.querySelector('button[type="submit"]');
      button.disabled = true;
      setLoginError('');
      try {
        await fn();
      } catch (err) {
        setLoginError(ERRORS[err.code] || t('login.failed'));
      } finally {
        button.disabled = false;
      }
    };
  }

  function bindLogin() {
    const emailForm = $('#email-form');
    emailForm.addEventListener('submit', withBusy(emailForm, async () => {
      const email = $('#email').value;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) throw Object.assign(new Error(), { code: 'invalid_email' });
      await requestCode(email);
      state.authNote = '';
      showLogin('code');
    }));

    const codeForm = $('#code-form');
    codeForm.addEventListener('submit', withBusy(codeForm, async () => {
      const code = $('#code').value.replace(/\D/g, '');
      if (code.length !== 6) throw Object.assign(new Error(), { code: 'invalid_code' });
      const data = await api('/verify', { body: { email: state.loginEmail, code } });
      clearPending();
      state.user = data.user;
      state.signedInAt = Date.now();
      startApp();
    }));

    $('#code').addEventListener('input', (e) => {
      const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
      e.target.value = digits;
      if (digits.length === 6) codeForm.requestSubmit();
    });

    $('#resend').addEventListener('click', async () => {
      try {
        await requestCode(state.loginEmail);
        setLoginError('');
        startResendTimer();
      } catch (err) {
        setLoginError(ERRORS[err.code] || t('login.resendFailed'));
      }
    });
    $('#change-email').addEventListener('click', () => { clearPending(); showLogin('email'); });
  }

  /* ----------------------------------------------------------- Приложение */

  function startApp() {
    $('#login').hidden = true;
    $('#app').hidden = false;
    renderWho();
    const fromHash = location.hash.slice(1);
    if (tabs().some((tab) => tab.id === fromHash)) state.tab = fromHash;
    // Свой рабочий экран «🏠 Мой день» — первым (менеджер, механик, курьер)
    else if (state.user?.home && tabs().some((tab) => tab.id === 'home')) state.tab = 'home';
    // Механик открывает приложение на своей вкладке «🔧 Сервис»
    else if (isMechanic() && tabs().some((tab) => tab.id === 'service')) state.tab = 'service';
    // Открыли из уведомления: /?open=requests или /?open=chat:<ключ>
    const opening = new URLSearchParams(location.search).get('open') || '';
    if (opening === 'requests' && tabs().some((tab) => tab.id === 'requests')) state.tab = 'requests';
    // Push «Бронь отменена. Заявка ещё нужна?» — вкладка «Заявки» и карточка, когда список загрузится
    if (/^request:\d+$/.test(opening) && tabs().some((tab) => tab.id === 'requests')) { state.tab = 'requests'; state.openRequestId = Number(opening.slice(8)); }
    // Push «⚠ Новые ошибки отдела» — сразу список
    if (opening === 'alerts') setTimeout(openWarn, 0);
    // Старая вкладка «Диалоги» — теперь «Без заявки» внутри «💬 Переписок»
    if (state.tab === 'dialogs') { state.tab = 'bots'; bots.show('dialogs'); }
    if (!tabs().some((tab) => tab.id === state.tab)) state.tab = tabs()[0]?.id || 'overview';
    renderTabs();
    render();
    history.replaceState({ jm: 1, tab: state.tab }, '', `${location.pathname}#${state.tab}`);
    if (opening.startsWith('chat:')) bots.openChat({ key: opening.slice(5) });
    // Push «🤝 Какой агент?» — карточка брони
    if (/^deal:\d+$/.test(opening)) setTimeout(() => deals.open(Number(opening.slice(5))), 0);
    // Push «Клиент пропал 2-й раз — «Проблемный»?» — карточка клиента в CRM
    if (/^crm:\d+$/.test(opening) && tabs().some((x) => x.id === 'crm')) setTimeout(() => openClient(Number(opening.slice(4))), 0);
    // Push про деньги (кончились деньги на ИИ, запрос выплаты агента) — «Финансы», нужный раздел
    if (/^finance:[a-z]+$/.test(opening) && tabs().some((x) => x.id === 'finance')) setTimeout(() => goProblem('finance', opening.slice(8)), 0);
    loadData();
    if (state.tab === 'site') loadModels();
    if (state.tab === 'server') startServerPolling();
    if (state.tab === 'scheme') scheme.start();
    if (state.tab === 'journal') journal.show();
    if (state.tab === 'access') access.load();
    if (state.tab === 'finance') finance.load();
    if (state.tab === 'bots') bots.load();
    if (state.tab === 'team') team.load();
    if (state.tab === 'logistics') logistics.load();
    if (state.tab === 'factory' || (state.tab === 'overview' && seesFactory())) factory.load();
    if (state.tab === 'board') tvBoard.load();
    if (state.tab === 'pult') pult.load();
    if (state.tab === 'analyst') analyst.load();
    if (state.tab === 'home') myDay.load();
    // «📚 Правила»: грузим сразу у всех — значок «🆕», если правила поменялись
    if (tabs().some((tab) => tab.id === 'rules')) rules.load();
    if (state.tab === 'crm') crm.load();
    if (state.tab === 'marketing') marketing.load();
    if (state.tab === 'price') priceTab().load();
    if (state.tab === 'tickets') tickets.load();
    if (state.tab === 'ops') ops.load();
    // «🔧 Сервис»: у механика грузим сразу — значок новых заявок на кнопке
    if (state.tab === 'service' || isMechanic()) service.load();
    // Открыли сразу на вкладке (или обновили страницу) — её данные тоже грузим
    if (state.tab === 'settings') settings.load();
    if (state.tab === 'docs') docs.load();
    if (state.tab === 'cabinet') cabinet.load();
    if (state.tab === 'invest') investor.load();
    clearInterval(state.timer);
    state.timer = setInterval(() => { if (!document.hidden) loadData(); }, REFRESH_MS);
    loadServerAlert();
    loadTicketsBadge();
    renderOpButton();
    refreshOpBadge();
    loadAttention();
    loadAlerts();
    preloadGame();
    renderPushBar();
    keepPush();
    clearInterval(state.alertTimer);
    state.alertTimer = setInterval(() => { loadServerAlert(); loadTicketsBadge(); refreshOpBadge(); loadAttention(); loadAlerts(); pulse.tick(); }, 30 * 1000);
  }

  async function loadData() {
    try {
      // Загружаем только то, что роли разрешено видеть
      const empty = (value) => Promise.resolve(value);
      const [fleet, requests, dashboard, tasks] = await Promise.all([
        can('fleet.view') || can('calendar.view') || can('overview.view') ? api('/fleet') : empty({ cars: [], group: {} }),
        can('requests.view') || can('overview.view') ? api('/requests') : empty({ requests: [] }),
        // Без проблем и прогноза обзор всё равно покажем
        can('overview.view') ? api(`/dashboard?lang=${lang}`).catch((err) => (err.status === 401 ? Promise.reject(err) : null)) : empty(null),
        // Внутренние заявки — у всех свои (владелец и админ видят все), кроме гостя
        isGuest() ? empty(null) : api('/tasks').catch((err) => (err.status === 401 ? Promise.reject(err) : null))
      ]);
      if (tasks) { state.tasks = tasks.tasks || []; state.assignees = tasks.assignees || []; }
      state.fleet = fleet;
      // Календарь на свои даты — тоже освежить (старая картинка видна, пока грузится новая)
      if (state.calData) state.calData.stale = true;
      state.requests = requests.requests || [];
      if (state.openRequestId && state.requests.some((r) => r.id === state.openRequestId)) { const id = state.openRequestId; setTimeout(() => reqcrm.openCard(id), 0); }
      state.openRequestId = null;
      state.canManageRequests = Boolean(requests.canManage);
      // Взять в работу, «не могу», комментарий — всем, кому открыты заявки; вернуть в новые — свою или владелец/админ
      state.canWorkRequests = Boolean(requests.canWork);
      state.canReleaseRequests = Boolean(requests.canRelease);
      // Кому можно передать заявку («🤝 Передать»)
      state.team = requests.team || [];
      if (dashboard) state.dashboard = dashboard;
      state.dashboardFailed = !dashboard;
      state.offline = false;
      showDataError(fleet.error ? t('app.syncProblem', { error: fleet.error }) : '');
      render({ background: true });
      // Заявки поменялись (взяли, вернули, передали…) — число на вкладке браузера и 🔔 тоже, сразу; ⚠ — тоже
      loadAttention();
      loadAlerts();
      if (state.tab === 'service' || isMechanic()) service.load();
      // «🏠 Мой день» — освежаем вместе со всем порталом
      if (state.tab === 'home') myDay.load();
    } catch (err) {
      if (err.status === 401) return showLogin('email', err.code === 'no_access' ? ERRORS.no_access : '');
      // Связи с сервером нет — это проблема IT, показываем её в окне «Проблемы»
      state.offline = true;
      showDataError(t('app.loadFailed'));
      render({ background: true });
    }
  }

  function showDataError(message) {
    $('#data-error').hidden = !message;
    $('#data-error').textContent = message;
  }

  function newRequestsCount() {
    // Новые клиентские и новые внутренние, поставленные мне
    return state.requests.filter((r) => r.status === 'new' && !r.archived).length
      + (state.tasks || []).filter((x) => x.stage === 'new' && x.mine && !x.archived).length;
  }

  /** Имя и роль в строке состояния: «Николай · Админ» */
  function renderWho() {
    const user = state.user;
    if (!user) return;
    const role = user.role === 'admin' ? 'admin' : 'staff';
    const name = user.role === 'admin' ? t('role.admin') : (user.roleName ? trRu(user.roleName) : t('role.viewer'));
    // Агент и инвестор: имя — кнопка в свой кабинет (вернуться к ссылкам и цифрам из любой вкладки)
    const home = user.sourceId ? 'cabinet' : user.investor ? 'invest' : '';
    const who = esc(user.name || user.email);
    $('#who').innerHTML = `${home ? `<button type="button" class="who-home" data-who-home="${home}" title="${esc(t(`who.home.${home}`))}">${who} ›</button>` : who} <span class="role role--${role}">${esc(name)}</span>`;
    const note = $('#cabinet-note');
    if (note) {
      note.hidden = !user.cabinetMissing;
      note.textContent = user.cabinetMissing ? `🔗 ${t('who.noCabinet')}` : '';
    }
  }

  /**
   * Вкладки сверху: подписи у всех, если помещаются; иначе подпись только у открытой;
   * если тесно и так — одни значки (название — во всплывающей подсказке)
   */
  function fitTopTabs() {
    const top = document.querySelector('.tabs--top');
    const bar = top?.closest('.topbar');
    if (!bar || getComputedStyle(top).display === 'none') return;
    // Левый столбик начинается сразу под полосой
    if (bar.offsetHeight) document.body.style.setProperty('--topbar-h', `${bar.offsetHeight}px`);
    const right = bar.querySelector('.topbar__right');
    const brand = bar.querySelector('.brand');
    const fits = () => {
      const last = top.lastElementChild?.getBoundingClientRect();
      const first = top.firstElementChild?.getBoundingClientRect();
      return bar.scrollWidth <= bar.clientWidth + 1 && top.scrollWidth <= top.clientWidth + 1
        && (!last || !right || last.right <= right.getBoundingClientRect().left - 6)
        && (!first || !brand || brand.getBoundingClientRect().right <= first.left - 6);
    };
    top.classList.remove('tabs--compact', 'tabs--icons');
    if (fits()) return;
    top.classList.add('tabs--compact');
    if (fits()) return;
    top.classList.add('tabs--icons');
    // Значки прокручиваются вбок — открытая вкладка должна быть видна
    const cur = top.querySelector('[aria-current="page"]');
    if (cur && top.scrollWidth > top.clientWidth) {
      const box = top.getBoundingClientRect();
      const r = cur.getBoundingClientRect();
      if (r.left < box.left) top.scrollLeft -= box.left - r.left + 8;
      else if (r.right > box.right) top.scrollLeft += r.right - box.right + 8;
    }
  }
  // Колесо мыши над значками вкладок листает их вбок (когда они не помещаются)
  document.querySelector('.tabs--top')?.addEventListener('wheel', (event) => {
    const top = event.currentTarget;
    if (top.scrollWidth <= top.clientWidth + 1 || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    top.scrollLeft += event.deltaY;
    event.preventDefault();
  }, { passive: false });
  let fitTimer = null;
  window.addEventListener('resize', () => { clearTimeout(fitTimer); fitTimer = setTimeout(fitTopTabs, 100); });
  document.fonts?.ready?.then(() => fitTopTabs());

  /** Значок на вкладке «Сервер»: красный — авария, жёлтый — предупреждение */
  function serverDot() {
    const a = state.serverAlert;
    if (!a || (!a.warning && !a.caution)) return '';
    const label = t(a.warning ? 'tab.alertWarning' : 'tab.alertCaution');
    return `<span class="tab-alert tab-alert--${a.warning ? 'warning' : 'caution'}" role="img" aria-label="${esc(label)}" title="${esc(label)}"></span>`;
  }

  /** Состояние ламп сервера — раз в 30 секунд (значок виден на любой вкладке) */
  async function loadServerAlert() {
    if (!can('server.view') || document.hidden) return;
    try {
      const s = await api('/server/status');
      const changed = JSON.stringify(state.serverAlert) !== JSON.stringify({ warning: s.warning, caution: s.caution });
      state.serverAlert = { warning: s.warning, caution: s.caution };
      if (changed) renderTabs();
    } catch { /* нет связи — значок не трогаем */ }
  }

  /** Красное число на вкладке «Ошибки и предложения»: что ещё не закрыто (разбирающим) или новые ответы (автору) */
  function ticketsCount() {
    const n = state.ticketsBadge?.count || 0;
    if (!n) return '';
    const label = t(state.ticketsBadge.handler ? 'tk.badgeNew' : 'tk.badgeAnswers');
    return `<span class="count count--tickets" title="${esc(label)}" aria-label="${esc(`${label}: ${n}`)}">${n}</span>`;
  }

  /** Счётчик тикетов — раз в 30 секунд вместе с лампами сервера */
  async function loadTicketsBadge() {
    if (!can('tickets.view') || document.hidden) return;
    try {
      const b = await api('/tickets/badge');
      setTicketsBadge(b.count, b.handler);
    } catch { /* нет связи — счётчик не трогаем */ }
  }

  function setTicketsBadge(count, handler) {
    const was = state.ticketsBadge?.count;
    state.ticketsBadge = { count, handler };
    if (was === count) return;
    renderTabs();
    // Разбирающему пришёл новый тикет, пока вкладка открыта — обновляем список
    if (handler && was !== undefined && state.tab === 'tickets' && tickets.canRefresh()) tickets.load();
  }

  function renderTabs() {
    const count = newRequestsCount();
    const list = tabs().filter((x) => !NO_BUTTON[x.id]);
    const current = NO_BUTTON[state.tab] || state.tab;
    // Внизу на телефоне — только значки (подпись видна у открытого раздела),
    // поэтому у кнопки есть aria-label и title с названием
    const button = (tab) => `
      <button type="button" data-tab="${tab.id}" aria-label="${esc(tab.title)}" title="${esc(tab.title)}" ${current === tab.id ? 'aria-current="page"' : ''}>
        ${ICONS[tab.id]}<span class="tab__label">${esc(tab.title)}</span>
        ${tab.id === 'requests' && count ? `<span class="count">${count}</span>` : ''}
        ${tab.id === 'service' && service.newCount() ? `<span class="count">${service.newCount()}</span>` : ''}
        ${tab.id === 'server' ? serverDot() : ''}
        ${tab.id === 'tickets' ? ticketsCount() : ''}
        ${tab.id === 'rules' && rules.hasNew() ? '<span class="count" title="🆕">!</span>' : ''}
        ${tabAlert(tab.id)}
      </button>`;
    const html = list.map(button).join('');
    const top = document.querySelector('.tabs--top');
    top.innerHTML = html;
    fitTopTabs();
    renderSide(list, button);
    const bottom = document.querySelector('.tabs--bottom');
    // «Установить приложение» — пункт меню «Ещё» (пока портал не установлен)
    const extras = installOffered() ? [`
      <button type="button" data-install="menu">${ICONS.install}<span class="tab__label">${esc(t('tab.install'))}</span></button>`] : [];
    const first = bottomFirst();
    const rank = (tab) => (first.includes(tab.id) ? first.indexOf(tab.id) : first.length);
    if (list.length <= BOTTOM_MAX && !extras.length) {
      bottom.innerHTML = [...list].sort((a, b) => rank(a) - rank(b)).map(button).join('');
    } else {
      // «Ошибки и предложения» всегда внизу (перед «Ещё») — цветной значок на виду
      const pinned = list.filter((tab) => tab.id === 'tickets');
      const others = list.filter((tab) => tab.id !== 'tickets').sort((a, b) => rank(a) - rank(b));
      const main = [...others.slice(0, BOTTOM_MAX - 1 - pinned.length), ...pinned];
      const rest = others.slice(main.length - pinned.length);
      const inRest = rest.some((tab) => tab.id === current);
      const more = t('tab.more');
      // «Сервер» спрятан в «Ещё» — значок тревоги и на кнопке «Ещё»
      const hidden = rest.map((tab) => tabBadge(tab.id)).filter(Boolean);
      const hiddenErrors = hidden.filter((b) => b.kind === 'error').reduce((n, b) => n + b.n, 0);
      const hiddenWarns = hiddenErrors ? 0 : hidden.reduce((n, b) => n + b.n, 0);
      const moreDot = (rest.some((tab) => tab.id === 'server') ? serverDot() : '')
        + (rest.some((tab) => tab.id === 'tickets') ? ticketsCount() : '')
        + (hiddenErrors ? badgeHtml({ kind: 'error', n: hiddenErrors }) : hiddenWarns ? badgeHtml({ kind: 'warn', n: hiddenWarns }) : '');
      bottom.innerHTML = `${main.map(button).join('')}
        <button type="button" data-more aria-label="${esc(more)}" title="${esc(more)}" aria-expanded="${state.moreOpen}" ${inRest ? 'aria-current="page"' : ''}>${ICONS.more}<span class="tab__label">${esc(more)}</span>${moreDot}</button>
        ${state.moreOpen ? moreMenu(rest, button, extras) : ''}`;
    }
    // Открытое «Ещё» поверх строки помощника и круглых кнопок (они ниже по слою)
    document.body.classList.toggle('more-open', Boolean(state.moreOpen && bottom.querySelector('.tabs-more')));
  }

  /**
   * Компьютер: слева — все те же вкладки, что в верхней полосе, со словами (решение владельца 31.12: значки знают не
   * все). Много вкладок — разделами, как в «Ещё» на телефоне. На узком экране и в «Игре» столбик спрятан (staff.css)
   */
  let sideHtml = '';
  let sideTab = '';
  function renderSide(list, button) {
    const side = document.querySelector('.tabs--side');
    if (!side) return;
    // «Ошибки и предложения» закреплены внизу: красный счётчик виден и на ноутбуке, где не помещаются все вкладки
    const pinned = list.filter((x) => x.id === 'tickets');
    const main = list.filter((x) => x.id !== 'tickets');
    const groups = list.length > MORE_FLAT_MAX
      ? [...MORE_GROUPS, ['other', list.map((x) => x.id).filter((id) => !MORE_GROUPS.some(([, ids]) => ids.includes(id)))]]
        .map(([g, ids]) => [t(`tab.grp.${g}`), main.filter((x) => ids.includes(x.id))]).filter(([, x]) => x.length)
      : [['', main]];
    const html = groups.map(([title, items]) => `<div class="side__group"${title ? ` role="group" aria-label="${esc(title)}"` : ''}>
        ${title ? `<div class="side__title">${esc(title)}</div>` : ''}${items.map(button).join('')}</div>`).join('')
      + (pinned.length ? `<div class="side__pin">${pinned.map(button).join('')}</div>` : '');
    if (sideHtml === html) return;
    const moved = sideTab !== state.tab;
    sideHtml = html;
    sideTab = state.tab;
    side.innerHTML = html;
    // Столбик не поместился по высоте — открытая вкладка всё равно на виду
    if (moved) side.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }

  /** Окно «Ещё»: короткий список — строками, длинный — плитками по группам */
  function moreMenu(rest, button, extras) {
    if (rest.length <= MORE_FLAT_MAX) return `<div class="tabs-more" role="menu">${rest.map(button).join('')}${extras.join('')}</div>`;
    const inGroups = new Set(MORE_GROUPS.flatMap(([, ids]) => ids));
    const groups = MORE_GROUPS.map(([g, ids]) => [g, rest.filter((tab) => ids.includes(tab.id))]);
    groups.push(['other', rest.filter((tab) => !inGroups.has(tab.id))]);
    const html = groups.filter(([, list]) => list.length).map(([g, list]) => `<div class="tabs-more__group" role="group" aria-label="${esc(t(`tab.grp.${g}`))}">
        <div class="tabs-more__title">${esc(t(`tab.grp.${g}`))}</div>
        <div class="tabs-more__grid">${list.map(button).join('')}</div>
      </div>`).join('');
    return `<div class="tabs-more tabs-more--groups" role="menu">${html}${extras.length ? `<div class="tabs-more__extra">${extras.join('')}</div>` : ''}</div>`;
  }

  /* ------------------------------------- Установка на телефон как приложение */

  // Chrome / Samsung Internet на Android сами предлагают окно установки —
  // событие ловим заранее и показываем окно по нашей кнопке. На iPhone такого
  // окна нет: показываем подсказку «Поделиться → На экран „Домой“».
  const INSTALL_LATER_KEY = 'jm_staff_install_later';
  const INSTALL_PAUSE_MS = 14 * 24 * 3600 * 1000;
  let installPrompt = null;
  const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  /** Предлагаем только на телефонах и планшетах, если портал ещё не открыт как приложение */
  const installOffered = () => !isStandalone() && window.matchMedia('(pointer: coarse)').matches;

  function installPaused() {
    try {
      return Date.now() - Number(localStorage.getItem(INSTALL_LATER_KEY) || 0) < INSTALL_PAUSE_MS;
    } catch {
      return false;
    }
  }

  function renderInstall() {
    const box = $('#install');
    if (!box) return;
    // Плашка: окно установки доступно (Android) или это iPhone; «Не сейчас» —
    // прячем на 2 недели. По пункту в «Ещё» плашка открывается с подсказкой всегда.
    const show = state.user && installOffered() && (state.installHelp || (!installPaused() && (installPrompt || isIos())));
    box.hidden = !show;
    if (!show) return;
    const help = state.installHelp || (!installPrompt && isIos());
    const text = help
      ? esc(t(isIos() ? 'install.ios' : 'install.other', { share: '\u0001' })).replace('\u0001', SHARE_ICON)
      : esc(t('install.text'));
    box.innerHTML = `
      <img class="install__icon" src="icon-192.png?v=2" alt="" width="44" height="44" />
      <div class="install__body">
        <b>${esc(t('install.title'))}</b>
        <span>${text}</span>
      </div>
      <div class="install__actions">
        ${help ? '' : `<button type="button" class="btn btn--primary btn--small" data-install="go">${esc(t('install.button'))}</button>`}
        <button type="button" class="btn btn--small" data-install="later">${esc(t(help ? 'install.ok' : 'install.later'))}</button>
      </div>`;
  }

  async function onInstall(action) {
    if (action === 'later') {
      try { localStorage.setItem(INSTALL_LATER_KEY, String(Date.now())); } catch { /* приватный режим */ }
      state.installHelp = false;
      return renderInstall();
    }
    state.moreOpen = false;
    if (installPrompt) {
      const prompt = installPrompt;
      installPrompt = null;
      prompt.prompt();
      await prompt.userChoice.catch(() => null);
      state.installHelp = false;
    } else {
      // Окна установки нет (iPhone или браузер не предложил) — подсказка, как вручную
      state.installHelp = true;
      window.scrollTo(0, 0);
    }
    renderTabs();
    renderInstall();
  }

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installPrompt = event;
    renderInstall();
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    state.installHelp = false;
    renderInstall();
    if (state.user) renderTabs();
  });

  /* ------------------------ Внимание: число на вкладке браузера и уведомления */

  // Новые заявки и клиенты, которые ответили этому сотруднику, — число в заголовке
  // вкладки «(3) Jet Mobility Staff», красный кружок на значке вкладки и на значке
  // приложения. Сообщения на телефон присылает сервер (Web Push), даже когда портал закрыт.
  const TITLE = document.title;
  const PUSH_LATER_KEY = 'jm_staff_push_later';
  const PUSH_PAUSE_MS = 7 * 24 * 3600 * 1000;
  // icon — что сейчас нарисовано на значке вкладки (0 — обычный значок); synced — значок
  // уже сверен с сервером после входа или возвращения на вкладку
  const attn = { total: 0, want: 0, icon: 0, synced: false, nonce: 0, icons: null, img: null, push: { busy: false, note: '', code: '', run: 0 } };

  /* ------------------------------------------------ ⚠ Ошибки моего отдела */

  // Ошибки отделов сотрудника (менеджер — продажи, механик — сервис, владелец и админ — все): красное число
  // на ⚠ в шапке (только ошибки ●, без предупреждений), числа на вкладках, где их исправляют; по нажатию — список.
  // Число на вкладке браузера — только для 🔔 (ошибки висят долго, число бы не гасло)
  const warn = { open: false, data: null };
  async function loadAlerts() {
    if (!state.user || isGuest()) return;
    try {
      warn.data = await api(`/alerts?lang=${lang}`);
      showAlerts();
      if (warn.open) renderWarn();
    } catch { /* нет связи — оставляем как было */ }
  }
  const alertsByTab = (id) => (warn.data?.byTab || {})[id] || 0;
  function showAlerts() {
    const btn = document.getElementById('warn');
    const n = warn.data?.errors || 0;
    if (btn) {
      btn.hidden = !n;
      document.getElementById('warn-n').textContent = n ? (n > 99 ? '99+' : String(n)) : '';
    }
    const sig = JSON.stringify([warn.data?.byTab || {}, warn.data?.overview || null]);
    if (sig !== warn.sig) { warn.sig = sig; if (state.user) renderTabs(); }
    // ⚠ в строках «Парка»: изменился список машин с ошибками — перерисовать раздел (несохранённый ввод не трогаем)
    const cars = JSON.stringify(Object.entries(fleetAlerts()).sort());
    if (cars !== warn.cars) { warn.cars = cars; if (state.user && state.tab === 'fleet') render({ background: true }); }
  }
  /** Ошибки моих отделов по технике: госномер → сколько (как в ⚠ в шапке) */
  function fleetAlerts() {
    const out = {};
    for (const p of warn.data?.problems || []) {
      if (p.level === 'error' && p.target?.tab === 'fleet' && p.target.q) out[p.target.q] = (out[p.target.q] || 0) + 1;
    }
    return out;
  }
  /**
   * Значок на вкладке. «Обзор» (решение владельца): красный ⚠ — ошибки в «Обзоре»; ошибок нет — жёлтый ⚠ с числом
   * предупреждений; нет ни того, ни другого — значка нет. «Парк» у тех, кто видит «Обзор», значка не носит
   * (ошибки по технике считает «Обзор»); у механика без «Обзора» — как раньше. Остальные вкладки — число ошибок там,
   * где их исправляют
   */
  function tabBadge(id) {
    const seesOverview = !!warn.data?.overview && tabs().some((x) => x.id === 'overview');
    if (id === 'overview') {
      if (!seesOverview) return null;
      const local = clientProblems();
      const errors = warn.data.overview.errors + local.filter((p) => p.level === 'error').length;
      const warns = warn.data.overview.warns + local.filter((p) => p.level !== 'error').length;
      return errors ? { kind: 'error', n: errors } : warns ? { kind: 'warn', n: warns } : null;
    }
    if (id === 'fleet' && seesOverview) return null;
    const n = alertsByTab(id);
    return n ? { kind: 'error', n } : null;
  }
  function badgeHtml(b) {
    const label = t(b.kind === 'error' ? 'al.tabErrors' : 'al.tabWarns', { n: b.n });
    const cls = b.kind === 'error' ? 'count--warn' : 'count--yellow';
    return `<span class="count ${cls}" title="${esc(label)}" aria-label="${esc(label)}">⚠${b.n > 99 ? '99+' : b.n}</span>`;
  }
  function tabAlert(id) {
    const b = tabBadge(id);
    return b ? badgeHtml(b) : '';
  }
  function warnDialog() {
    let dlg = document.getElementById('warn-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'warn-dialog';
      dlg.className = 'sheet bell-sheet';
      dlg.addEventListener('close', () => { warn.open = false; });
      dlg.addEventListener('click', (event) => {
        if (event.target.closest('[data-warn-close]')) return dlg.close();
        // «Открыть вкладку» Аналитика — окно ⚠ закрыть (сам переход — общий обработчик)
        if (event.target.closest('[data-an-ovtab]')) return dlg.close();
        const go = event.target.closest('[data-problem]');
        if (go) { dlg.close(); goProblem(go.dataset.problem, go.dataset.q || '', go.dataset.deal, go.dataset.doc, go.dataset.job); }
      });
      document.body.appendChild(dlg);
    }
    return dlg;
  }
  function openWarn() {
    const dlg = warnDialog();
    warn.open = true;
    renderWarn();
    if (!dlg.open) dlg.showModal();
    loadAlerts();
  }
  function renderWarn() {
    const dlg = warnDialog();
    const list = warn.data?.problems || [];
    const errors = list.filter((p) => p.level === 'error');
    const warnings = list.filter((p) => p.level !== 'error');
    const group = (items) => CATEGORIES.map((c) => [c, items.filter((p) => p.category === c)]).filter(([, l]) => l.length)
      .map(([c, l]) => `<div class="pcat"><h3 class="pcat__title">${CATEGORY_ICON[c]} ${esc(t(`cat.${c}`))} · ${l.length}</h3>
        <p class="pcat__who muted jr-small">${esc(t(`cat.who.${c}`))}</p>${l.map(problemItem).join('')}</div>`).join('');
    dlg.innerHTML = `<div class="sheet__body">
        <div class="sheet__head"><h2>⚠ ${esc(t('al.title'))}</h2><button type="button" class="icon-btn icon-btn--plain" data-warn-close aria-label="${esc(t('vh.close'))}">×</button></div>
        <p class="muted jr-small">${esc(t('al.lead', { depts: (warn.data?.depts || []).map((c) => t(`catShort.${c}`)).join(', ') }))}</p>
        ${errors.length ? group(errors) : `<p class="ok-line">${esc(t('al.none'))}</p>`}
        ${warnings.length ? `<details class="al-warn"><summary>▲ ${esc(t('al.warnings', { n: warnings.length }))}</summary>${group(warnings)}</details>` : ''}
        <p class="muted jr-small">${esc(t('al.tip'))}</p>
      </div>`;
  }

  async function loadAttention() {
    if (!state.user || isGuest()) return;
    try {
      const data = await api('/attention');
      attn.data = data;
      // Первый раз после входа или возвращения на вкладку — значок перерисовать заново:
      // браузер мог оставить старый кружок (вкладку выгружали из памяти, страница спала в фоне)
      const force = !attn.synced;
      attn.synced = true;
      showAttention(Number(data.total) || 0, force);
      if (bell.open) renderBell();
    } catch { /* нет связи — оставляем как было */ }
  }
  // Вернулись на вкладку (или браузер достал страницу из памяти) — сверить значок с сервером.
  // Сами данные и число освежит loadData (он тоже ловит возвращение на вкладку).
  document.addEventListener('visibilitychange', () => { if (!document.hidden) attn.synced = false; });
  window.addEventListener('pageshow', (event) => { if (event.persisted) { attn.synced = false; loadAttention(); } });

  function showAttention(total, force = false) {
    // 🔔 в шапке: то же число, что на значке вкладки; нажали — список, что ждёт
    const btn = document.getElementById('bell');
    if (btn) {
      btn.hidden = !total;
      document.getElementById('bell-n').textContent = total ? (total > 99 ? '99+' : String(total)) : '';
    }
    // Значок вкладки сверяем отдельно от заголовка: он должен совпадать с 🔔 всегда
    attn.want = total;
    if (force || attn.icon !== total) paintFavicon(total, force);
    if (total === attn.total) return;
    attn.total = total;
    document.title = total ? `(${total > 99 ? '99+' : total}) ${TITLE}` : TITLE;
    try {
      if (total && navigator.setAppBadge) navigator.setAppBadge(total).catch(() => {});
      if (!total && navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {});
    } catch { /* браузер не умеет значок приложения */ }
  }

  /* ------------------------------------------------ 🔔 Ждут ответа */

  const bell = { open: false, busy: '' };
  function bellDialog() {
    let dlg = document.getElementById('bell-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'bell-dialog';
      dlg.className = 'sheet bell-sheet';
      dlg.addEventListener('close', () => { bell.open = false; });
      dlg.addEventListener('click', onBellClick);
      document.body.appendChild(dlg);
    }
    return dlg;
  }
  function openBell() {
    const dlg = bellDialog();
    bell.open = true;
    renderBell();
    if (!dlg.open) dlg.showModal();
    loadAttention();
  }
  function renderBell() {
    const dlg = bellDialog();
    const d = attn.data || { requests: 0, replies: [] };
    const reqs = Number(d.requests) || 0;
    const rows = (d.replies || []).map((r) => `<li class="bell-row">
        <div class="bell-row__who">${SOURCE_ICON[r.channel] || '💬'} <b>${esc(r.name || t('bell.client'))}</b> <span class="muted jr-small">${esc(dateTime(r.at))}</span></div>
        ${r.text ? `<div class="bell-row__text">«${esc(r.text)}»</div>` : ''}
        <div class="dc-actions">
          <button type="button" class="btn btn--small btn--primary" data-bell-chat="${esc(r.key)}">🗨 ${esc(t('bell.openChat'))}</button>
          <button type="button" class="btn btn--small" data-bell-done="${esc(r.key)}"${bell.busy === r.key ? ' disabled' : ''}>✓ ${esc(t('bell.noReply'))}</button>
        </div></li>`).join('');
    // 🛡 Охранник остановил бота — решают владелец и админ (кнопки — в переписке)
    const guard = (d.guard || []).map((g) => `<li class="bell-row bell-row--guard">
        <div class="bell-row__who">${SOURCE_ICON[g.channel] || '💬'} <b>${esc(g.name || t('bell.client'))}</b> <span class="muted jr-small">${esc(dateTime(g.at))}</span></div>
        <div class="bell-row__text">🛡 ${esc(t(`bt.g.r.${g.reason}`, { d: g.detail || '' }))}</div>
        ${g.text ? `<div class="bell-row__text">«${esc(g.text)}»</div>` : ''}
        <div class="dc-actions"><button type="button" class="btn btn--small btn--primary" data-bell-chat="${esc(g.key)}">🛡 ${esc(t('bell.guardDecide'))}</button></div></li>`).join('');
    dlg.innerHTML = `<div class="sheet__body">
        <div class="sheet__head"><h2>🔔 ${esc(t('bell.title'))}</h2><button type="button" class="icon-btn icon-btn--plain" data-bell-close aria-label="${esc(t('vh.close'))}">×</button></div>
        ${reqs ? `<p class="bell-req">📨 ${esc(t('bell.requests', { n: reqs }))} <button type="button" class="btn btn--small" data-bell-requests>${esc(t('bell.openRequests'))}</button></p>` : ''}
        ${guard ? `<p class="muted jr-small">🛡 ${esc(t('bell.guardLead'))}</p><ul class="bell-list">${guard}</ul>` : ''}
        ${rows ? `<p class="muted jr-small">${esc(t('bell.repliesLead'))}</p><ul class="bell-list">${rows}</ul>` : ''}
        ${!reqs && !rows && !guard ? `<p class="muted">${esc(t('bell.empty'))}</p>` : ''}
        <p class="muted jr-small">${esc(t('bell.tip'))}</p>
      </div>`;
  }
  async function onBellClick(event) {
    const el = event.target;
    const dlg = bellDialog();
    if (el.closest('[data-bell-close]')) { dlg.close(); return; }
    if (el.closest('[data-bell-requests]')) { dlg.close(); setTab('requests'); return; }
    const chat = el.closest('[data-bell-chat]');
    if (chat) { dlg.close(); bots.openChat({ key: chat.dataset.bellChat }); return; }
    const done = el.closest('[data-bell-done]');
    if (done && !bell.busy) {
      bell.busy = done.dataset.bellDone;
      renderBell();
      try {
        const data = await api('/attention/no-reply', { body: { key: bell.busy } });
        attn.data = data;
        showAttention(Number(data.total) || 0);
      } catch { /* не вышло — строка останется, можно нажать ещё раз */ }
      bell.busy = '';
      if (bell.open) renderBell();
    }
  }

  function paintFavicon(total, force = false) {
    if (!attn.icons) attn.icons = [...document.querySelectorAll('link[rel="icon"]')].map((link) => ({ link, href: link.getAttribute('href') }));
    if (!total) {
      attn.icon = 0;
      // Обычный значок — с новой меткой после «#»: адрес другой, и браузер точно перерисует
      // значок (файл тот же, качать заново не нужно)
      if (force || attn.nonce) {
        attn.nonce += 1;
        for (const { link, href } of attn.icons) link.setAttribute('href', `${href}#${attn.nonce}`);
      }
      return;
    }
    const draw = () => {
      // Пока грузилась картинка, число успело поменяться — рисует уже следующий вызов
      if (attn.want !== total) return;
      const size = 64;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const g = canvas.getContext('2d');
      g.drawImage(attn.img, 0, 0, size, size);
      // Красный кружок с числом — в правом верхнем углу, крупно: вкладка показывает значок в 16 точек
      g.fillStyle = '#e5322d';
      g.strokeStyle = '#fff';
      g.lineWidth = 4;
      g.beginPath();
      g.arc(42, 22, 20, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      const label = total > 9 ? '9+' : String(total);
      g.fillStyle = '#fff';
      g.font = `bold ${label.length > 1 ? 26 : 32}px system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(label, 42, 24);
      const url = canvas.toDataURL('image/png');
      // Сверка после возвращения на вкладку: тот же кружок браузер не перерисует, поэтому
      // сначала на миг обычный значок, потом кружок
      if (force) {
        attn.nonce += 1;
        for (const { link, href } of attn.icons) link.setAttribute('href', `${href}#${attn.nonce}`);
      }
      for (const { link } of attn.icons) link.setAttribute('href', url);
      attn.icon = total;
      attn.nonce = attn.nonce || 1;
    };
    if (attn.img?.complete && attn.img.naturalWidth) return draw();
    if (!attn.img || attn.img.complete) {
      attn.img = new Image();
      attn.img.src = 'icon-192.png?v=2';
    }
    attn.img.onload = draw;   // картинка ещё грузится — нарисует последнее число
    return undefined;
  }

  /* Плашка «Включить уведомления» — тем, кто работает с заявками, и админу с владельцем */
  const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const pushForMe = () => Boolean(state.user) && !state.user.readOnly && (can('requests.view') || ['admin', 'owner'].includes(state.user.role));
  const b64uToBytes = (text) => {
    const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  };
  const bytesToB64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const swReady = () => Promise.race([navigator.serviceWorker.ready, new Promise((_, reject) => setTimeout(() => reject(new Error('no_sw')), 10000))]);

  function pushPaused() {
    try {
      return Date.now() - Number(localStorage.getItem(PUSH_LATER_KEY) || 0) < PUSH_PAUSE_MS;
    } catch {
      return false;
    }
  }

  /** Подписать это устройство (или обновить подписку) и отдать её серверу */
  async function subscribePush({ test = false } = {}) {
    const reg = await swReady();
    const { key } = await api('/push/key');
    let sub = await reg.pushManager.getSubscription();
    // Подписка на другой ключ сервера (переустановили) — заменяем
    const old = sub?.options?.applicationServerKey;
    if (sub && old && bytesToB64u(old) !== key) {
      await sub.unsubscribe().catch(() => {});
      sub = null;
    }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(key) });
    return api('/push/subscribe', { body: { subscription: sub.toJSON(), lang, test } });
  }

  /** При входе: разрешение уже дано — тихо проверяем, что подписка на месте и на этого сотрудника */
  function keepPush() {
    if (!pushForMe() || !pushSupported() || Notification.permission !== 'granted') return;
    subscribePush().catch(() => {});
  }

  /** При выходе: это устройство больше не получает уведомления этого сотрудника */
  async function dropPush() {
    if (!pushSupported()) return;
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      if (sub) await api('/push/unsubscribe', { body: { endpoint: sub.endpoint } });
    } catch { /* нет связи — сервер сам уберёт подписку, когда она перестанет работать */ }
  }

  // Что показать после «Включить»: текст, кнопка «ещё раз» и подсказка, где разрешить вручную
  const PUSH_NOTES = {
    'push.done': { again: 'push.testAgain', how: 'fold' },
    'push.noPrompt': { again: 'push.again', how: 'open' },
    'push.denied': { again: 'push.check', how: 'open' },
    'push.noTest': { again: 'push.again' },
    'push.failed': { again: 'push.again' }
  };
  /** Где разрешить уведомления на этом устройстве */
  // Браузер Samsung Internet (и портал, установленный из него) — меню ≡ внизу и свои настройки уведомлений, не как в Chrome
  const isSamsungBrowser = () => /SamsungBrowser\//.test(navigator.userAgent);
  const pushHowKey = () => (isIos() ? 'push.howIos' : isSamsungBrowser() ? 'push.howSamsung'
    : /android/i.test(navigator.userAgent) ? 'push.howAndroid' : 'push.howDesktop');
  const pushHowList = () => `<ol class="pushbar__how">${t(pushHowKey(), { site: location.host }).split('\n').map((line) => `<li>${esc(line)}</li>`).join('')}</ol>`;

  function renderPushBar() {
    const box = $('#pushbar');
    if (!box) return;
    const { code, busy } = attn.push;
    // Раньше запретили на этом устройстве — тоже напоминаем (раз в неделю), как разрешить
    const note = attn.push.note || (!busy && pushSupported() && Notification.permission === 'denied' && !pushPaused() ? 'push.denied' : '');
    // На iPhone уведомления работают только в установленном приложении — там плашка «Установить»
    const show = pushForMe() && pushSupported() && !(isIos() && !isStandalone())
      && (note || busy || (Notification.permission === 'default' && !pushPaused()));
    box.hidden = !show;
    if (!show) return;
    const how = PUSH_NOTES[note] || {};
    const help = how.how === 'open' ? pushHowList()
      : how.how === 'fold' ? `<details class="pushbar__more"><summary>${esc(t('push.notCame'))}</summary>${pushHowList()}</details>` : '';
    // После неудачи — «ещё раз» и «позже»; после «готово» — «пробное ещё раз» и «понятно»
    const closeBtn = note === 'push.done' || note === 'push.noTest'
      ? `<button type="button" class="btn btn--small" data-push="close">${esc(t('install.ok'))}</button>`
      : `<button type="button" class="btn btn--small" data-push="later">${esc(t('install.later'))}</button>`;
    box.innerHTML = `
      <span class="install__icon pushbar__bell" aria-hidden="true">🔔</span>
      <div class="install__body">
        <b>${esc(t('push.title'))}</b>
        <span>${esc(busy ? t('push.waiting') : note ? t(note) : t('push.text'))}${code ? ` <code class="pushbar__code">${esc(code)}</code>` : ''}</span>
        ${busy ? '' : help}
      </div>
      <div class="install__actions">
        <button type="button" class="btn btn--primary btn--small" data-push="on" ${busy ? 'disabled' : ''}>${esc(busy ? t('push.wait') : t(how.again || 'push.on'))}</button>
        ${closeBtn}
      </div>`;
  }

  async function onPush(action) {
    if (action === 'later') {
      try { localStorage.setItem(PUSH_LATER_KEY, String(Date.now())); } catch { /* приватный режим */ }
      Object.assign(attn.push, { note: '', code: '', busy: false });
      attn.push.run += 1;
      return renderPushBar();
    }
    if (action === 'close') {
      Object.assign(attn.push, { note: '', code: '' });
      return renderPushBar();
    }
    const run = ++attn.push.run;
    Object.assign(attn.push, { busy: true, note: '', code: '' });
    renderPushBar();
    // Телефон не показал окно разрешения и молчит — через 20 секунд подсказка, как разрешить вручную
    // (ответ телефона всё равно примем, если он придёт позже)
    let asking = true;
    const slow = setTimeout(() => {
      if (!asking || attn.push.run !== run || !attn.push.busy) return;
      Object.assign(attn.push, { busy: false, note: 'push.noPrompt' });
      renderPushBar();
    }, 20000);
    let note = '';
    let code = '';
    try {
      const answer = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      asking = false;
      if (answer === 'granted') {
        const r = await subscribePush({ test: true });
        note = r.test ? 'push.done' : 'push.noTest';
      } else {
        // «default» — окно не показали или закрыли: Chrome так делает, если раньше запрос несколько раз закрывали
        note = answer === 'denied' ? 'push.denied' : 'push.noPrompt';
      }
    } catch (err) {
      // Код ошибки — чтобы по снимку экрана было понятно, что сломалось
      const name = err?.name && err.name !== 'Error' ? err.name : '';
      code = [name, typeof err?.code === 'string' ? err.code : err?.message].filter(Boolean).join(': ').slice(0, 90);
      note = err?.name === 'NotAllowedError' ? 'push.denied' : 'push.failed';
    }
    clearTimeout(slow);
    if (attn.push.run !== run) return undefined;   // уже нажали «ещё раз» или «позже»
    Object.assign(attn.push, { busy: false, note, code });
    return renderPushBar();
  }

  /** Ссылка из уведомления: /?open=requests — вкладка «Заявки», /?open=chat:<ключ> — разговор с клиентом, /?open=finance:<раздел> */
  function openFromLink(url) {
    let target = '';
    try { target = new URL(url, location.origin).searchParams.get('open') || ''; } catch { return; }
    if (target === 'requests' && tabs().some((x) => x.id === 'requests')) setTab('requests');
    else if (target === 'alerts') openWarn();
    else if (target.startsWith('chat:')) bots.openChat({ key: target.slice(5) });
    else if (/^deal:\d+$/.test(target)) deals.open(Number(target.slice(5)));
    else if (/^crm:\d+$/.test(target) && tabs().some((x) => x.id === 'crm')) openClient(Number(target.slice(4)));
    else if (/^request:\d+$/.test(target) && tabs().some((x) => x.id === 'requests')) {
      setTab('requests');
      const id = Number(target.slice(8));
      if ((state.requests || []).some((r) => r.id === id)) reqcrm.openCard(id);
      else { state.openRequestId = id; loadData(); }
    }
    // /?open=finance:agentpay — «Финансы», раздел (запрос выплаты агента)
    else if (/^finance:[a-z]+$/.test(target) && tabs().some((x) => x.id === 'finance')) goProblem('finance', target.slice(8));
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      const msg = event.data || {};
      if (!state.user) return;
      if (msg.type === 'push') {
        loadAttention();
        if (!document.hidden) loadData();
      }
      if (msg.type === 'open') openFromLink(msg.url);
    });
  }

  /* ------------------------------------ Кнопка «Назад» как в приложении */
  // Вкладки, карточки и окна — шаги истории: «Назад» закрывает окно, выходит из карточки,
  // возвращает на прошлую вкладку (а не уходит из портала)
  let ignorePop = false;
  const pendingPush = [];
  // Окна, которые закрыла кнопка «Назад»: событие close приходит позже, второй шаг назад ему не нужен (окно поверх окна)
  const closedByPop = new WeakSet();
  function historyPush(step) {
    const entry = { jm: 1, tab: state.tab, ...step };
    // Только что ушли «назад» из окна — запишем шаг, когда браузер закончит
    if (ignorePop) { pendingPush.push(entry); return; }
    history.pushState(entry, '', `#${entry.tab}`);
  }
  const pushStep = () => historyPush({ sub: true });
  const popStep = () => { if (history.state?.sub) { ignorePop = true; history.back(); } };
  const showModalNative = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function showModalWithBack() {
    showModalNative.call(this);
    if (!state.user) return;
    historyPush({ modal: true });
    this.addEventListener('close', () => {
      if (closedByPop.delete(this) || !history.state?.modal) return;
      ignorePop = true;
      history.back();
    }, { once: true });
  };
  /** Карточка внутри вкладки: вкладка сама решает, что значит «назад» */
  function tabBack(tab) {
    if (tab === 'docs') return docs.back();
    if (tab === 'crm') return crm.back();
    return false;
  }
  window.addEventListener('popstate', (event) => {
    if (ignorePop) {
      ignorePop = false;
      for (const entry of pendingPush.splice(0)) history.pushState(entry, '', `#${entry.tab}`);
      return;
    }
    if (!state.user) return;
    // 1. Открыто окно (фото, операция, статус…) — закрываем его
    const dialogs = [...document.querySelectorAll('dialog[open]')];
    if (dialogs.length) {
      closedByPop.add(dialogs[dialogs.length - 1]);
      dialogs[dialogs.length - 1].close();
      return;
    }
    const s = event.state || {};
    const tab = (s.tab || location.hash.slice(1)) || state.tab;
    // 2. Карточка (договор, клиент) — назад к списку
    if (tab === state.tab && !s.sub && tabBack(state.tab)) return;
    // 3. Другая вкладка
    if (tab !== state.tab && tabs().some((x) => x.id === tab)) setTab(tab, { fromHistory: true });
  });

  function setTab(tab, { fromHistory = false, replace = false, viaGame = false } = {}) {
    // Старая вкладка «Диалоги» (ссылки, история) — теперь «Без заявки» внутри «💬 Переписок»
    if (tab === 'dialogs') { tab = 'bots'; bots.show('dialogs'); }
    if (!tabs().some((x) => x.id === tab)) tab = tabs()[0]?.id || 'overview';
    const changed = tab !== state.tab;
    // Ушли с «Завода» кнопкой из окна блока — окно закрываем
    if (changed) document.getElementById('fa-dialog')?.close();
    // «Игра»: на телефоне — на весь экран; ушли из неё её кнопкой — показываем дорогу обратно
    if (tab === 'game') {
      if (changed) state.beforeGame = state.tab;
      state.fromGame = false;
      if (isPhone()) enterGameFull();
    } else if (changed && state.tab === 'game') {
      if (viaGame) state.fromGame = true;
      else if (gameFull.on) exitGameFull();
    }
    // Для тикета запоминаем, на какой вкладке был сотрудник
    if (tab === 'tickets' && state.tab !== 'tickets') state.prevTab = state.tab;
    state.tab = tab;
    state.moreOpen = false;
    if (tab === 'journal') journal.show();
    if (tab === 'access') access.load();
    if (tab === 'finance') finance.load();
    if (tab === 'bots') bots.load();
    if (tab === 'team') team.load();
    if (tab === 'logistics') logistics.load();
    if (tab === 'factory' || (tab === 'overview' && seesFactory())) factory.load();
    if (tab === 'board') tvBoard.load();
    if (tab === 'pult') pult.load();
    if (tab === 'analyst') analyst.load();
    if (tab === 'home') myDay.load();
    if (tab === 'rules') rules.load();
    if (tab === 'crm') crm.load();
    if (tab === 'marketing') marketing.load();
    if (tab === 'price') priceTab().load();
    if (tab === 'tickets') tickets.load();
    if (tab === 'ops') ops.load();
    if (tab === 'service') service.load();
    if (tab === 'settings') settings.load();
    if (tab === 'docs') docs.load();
    if (tab === 'cabinet') cabinet.load(state.cabinetPreview);
    if (tab === 'invest') investor.load(state.investorPreview);
    if (tab === 'site' && !state.models) loadModels();
    // «Парк» и календарь: свежие данные при входе (новый инвестор, статус поменяли на другой вкладке или на телефоне)
    if (tab === 'fleet' || tab === 'calendar') loadData();
    if (tab === 'server') startServerPolling();
    else stopServerPolling();
    // «Схема» сама обновляет цифры раз в 15 секунд, пока открыта
    if (tab === 'scheme') { if (changed) scheme.start(); } else scheme.stop();
    if (fromHistory) { /* шаг уже в истории */ } else if (changed && !replace) historyPush({ tab });
    else history.replaceState({ jm: 1, tab }, '', `#${tab}`);
    renderTabs();
    render();
    window.scrollTo(0, 0);
  }

  /** «Игра»: модуль большой, грузим только когда открыли вкладку */
  let gameLoading = false;
  // Что игра может делать в портале: кнопки рабочего места ведут в разделы и «＋ Операция»
  /** Личная настройка: сотруднику — на сервере, гостю — только до закрытия страницы (менять в портале он ничего не может) */
  async function savePref(patch) {
    const prefs = isGuest() ? { ...state.user.prefs, ...patch } : (await api('/prefs', { body: patch })).prefs;
    if (state.user) state.user.prefs = prefs;
  }
  const gamePortal = {
    can,
    mayOp: (kind) => mayOp(kind),
    hasTab: (id) => tabs().some((x) => x.id === id),
    // Название раздела портала на языке сотрудника (в карточке: где сейчас работает человек)
    tabName: (id) => (ALL_TABS.includes(id) ? t(`tab.${id}`) : id),
    setTab: (tab) => setTab(tab, { viaGame: true }),
    openInventory: () => inventory.open(),
    // Расстановка блоков игры: своя (для роли, которую смотрю) и стандарт роли (админ, владелец)
    saveLayout: (role, layout) => api('/game/layout', { body: { role, layout } }),
    saveRoleLayout: (role, layout) => api('/game/layout/role', { body: { role, layout } }),
    // Операция — окном поверх игры: сохранили и закрыли — снова в игре на том же месте
    openOp: (kind, prefill = {}) => (kind ? op.openKind(kind, prefill) : op.open()),
    newContract: (prefill = {}) => { setTab('docs', { viaGame: true }); docs.openNew(prefill); },
    // Карточка брони или аренды — окном поверх игры («Входящие»: выдача и возврат)
    openDeal: (id) => deals.open(Number(id)),
    // Карточка техники в «Парке» (проверка статуса: там правка дат и клиента сделки)
    openVehicle: (plate) => openVehicle(plate, { viaGame: true }),
    // Проверка статуса прямо из «Входящих» игры: что верно — портал (отчёт группы) или WS
    checkStatus: async (vehicleId, choice) => {
      const r = await api('/fleet/check', { body: { vehicleId, choice, note: 'выбрано в «Игре»' } });
      loadData();
      return r;
    },
    dealNo: (d) => deals.noOf(d),
    openRequests: (filter = 'all') => { state.reqFilter = filter; setTab('requests', { viaGame: true }); },
    // Карточка заявки — окном поверх игры (бронь из неё — тоже окном)
    openRequest: (id) => {
      if ((state.requests || []).some((r) => r.id === Number(id))) return reqcrm.openCard(Number(id));
      state.reqFilter = 'all';
      return setTab('requests', { viaGame: true });
    },
    openTarget: (target) => {
      if (!target?.tab) return;
      if (target.tab === 'price' && !isGuest()) { price.show({ q: target.q || '' }); return setTab('price', { viaGame: true }); }
      if (target.tab === 'journal') { setTab('journal', { viaGame: true }); return journal.show({ plate: target.q || '' }); }
      state.filters = { q: target.q || '', type: 'all', status: 'all', investor: 'all' };
      if (target.tab === 'requests') state.reqFilter = 'new';
      return setTab(target.tab, { viaGame: true });
    },
    exitFull: () => leaveGame(),
    // «Город модулей» за дверью серверной (владелец и админ): те же цифры, что во вкладке «Схема»
    schemeModel: () => window.STAFF_SCHEME.model({ api, t, tn, esc, dateTime, hasTab: (id) => tabs().some((x) => x.id === id), tabName: (id) => t(`tab.${id}`) }),
    // Анимации в игре: все / только важные / выкл. — личная настройка (как вид помощника)
    animMode: () => state.user?.prefs?.anim || 'all',
    setAnimMode: (mode) => savePref({ anim: mode }),
    labelsMode: () => state.user?.prefs?.labels || 'important',
    setLabelsMode: (mode) => savePref({ labels: mode }),
    // «Игра»: стандартный или эмоциональный режим (сценки) — у каждого сотрудника свой
    emoMode: () => state.user?.prefs?.emo || 'standard',
    setEmoMode: (mode) => savePref({ emo: mode }),
    // Внешность персонажа: своя; владельцу и админу — любого
    avatars: () => api('/avatars'),
    saveAvatar: (id, avatar) => api('/avatar', { body: { id, avatar } }),
    takeRequest: async (id) => { await api('/requests/take', { body: { id } }); loadData(); },
    // Робот в «Игре»: его карточка во вкладке «Персонал» и разговор с ИИ-агентом в «Совете» (владелец и админ)
    openTeamMember: (key) => { team.openMember(key); setTab('team', { viaGame: true }); },
    askCouncil: (dept) => { team.askCouncil(dept); setTab('team', { viaGame: true }); },
    // Заявки «🔧 Сервис»: карточка — окном поверх игры; «✋ Принял» — прямо из мини-CRM механика
    openServiceJob: (id) => service.openCard(Number(id)),
    serviceStage: async (id, stage) => { await api('/service/stage', { body: { id, stage } }); service.load(); },
    // Внутренняя заявка (задача) окном поверх игры — как «＋ Задача» в «Заявках»; staffId — кому (из игры)
    canTask: () => Boolean(state.user),
    assigneeOf: (staffId) => (state.assignees || []).find((a) => a.id === Number(staffId)) || null,
    newTask: async ({ staffId = null, onSaved = null } = {}) => {
      if (!(state.assignees || []).length) {
        try { const r = await api('/tasks'); state.tasks = r.tasks || []; state.assignees = r.assignees || []; } catch { /* окно всё равно откроем */ }
      }
      const who = staffId ? (state.assignees || []).find((a) => a.id === Number(staffId)) : null;
      const done = onSaved ? (r) => onSaved({ ...r, staffId: (state.assignees || []).find((a) => a.email === r.assigneeEmail)?.id ?? null }) : null;
      reqcrm.newTask({ assigneeEmail: who ? who.email : '', onSaved: done });
    }
  };
  /*
   * Файлы игры — версии в одном месте (game.js берёт отсюда адрес 3D-модуля). Чтобы «Игра» открывалась
   * быстро, после входа в портал, когда страница свободна, браузер заранее скачивает игру и 3D-графику
   * (кроме режима экономии трафика и выбранной 2D-графики). Сама игра при этом не запускается.
   */
  const GAME_FILES = { game: 'game.js?v=72', g3d: 'game3d.js?v=12', three: 'vendor/three.module.min.js' };
  window.STAFF_GAME_FILES = GAME_FILES;
  let gamePreloaded = false;
  function preloadGame() {
    if (gamePreloaded || !gameOn() || window.STAFF_GAME) return;
    try { if (navigator.connection?.saveData) return; } catch { /* нет данных о сети */ }
    gamePreloaded = true;
    let want3d = true;
    try { want3d = localStorage.getItem('gm.gfx') !== '2d'; } catch { /* по умолчанию 3D */ }
    const go = () => {
      const add = (rel, href, as) => {
        if (document.querySelector(`link[rel="${rel}"][href="${href}"]`)) return;
        const link = document.createElement('link');
        link.rel = rel;
        link.href = href;
        if (as) link.as = as;
        document.head.append(link);
      };
      add('preload', GAME_FILES.game, 'script');
      if (want3d) { add('modulepreload', GAME_FILES.g3d); add('modulepreload', GAME_FILES.three); }
    };
    // Не мешаем первому показу портала: через 3 с, когда браузер свободен
    setTimeout(() => (window.requestIdleCallback ? window.requestIdleCallback(go, { timeout: 5000 }) : go()), 3000);
  }
  function mountGame(view) {
    if (window.STAFF_GAME) { window.STAFF_GAME.mount(view, gamePortal); return; }
    view.innerHTML = loadingBox();
    if (gameLoading) return;
    gameLoading = true;
    const script = document.createElement('script');
    script.src = GAME_FILES.game;
    script.onload = () => { gameLoading = false; if (state.tab === 'game' && window.STAFF_GAME) window.STAFF_GAME.mount($('#view'), gamePortal); };
    script.onerror = () => { gameLoading = false; if (state.tab === 'game') $('#view').innerHTML = `<div class="empty">${esc(t('app.loadFailed'))}</div>`; };
    document.head.append(script);
  }

  /** background — фоновое обновление данных (таймер, возврат на вкладку браузера) */
  function render({ background = false } = {}) {
    const fleet = state.fleet;
    renderWho();
    renderInstall();
    renderPushBar();
    $('#updated').innerHTML = fleet?.updatedAt
      ? esc(t('app.dataAt', { time: '\u0001' })).replace('\u0001', `<b>${esc(fmtTime.format(new Date(fleet.updatedAt)))}</b>`)
      : esc(fleet ? (fleet.enabled ? t('app.loadingWs') : t('app.wsOff')) : t('app.loading'));
    renderTabs();
    // Пока в форме раздела есть несохранённый ввод, фоновое обновление раздел не перерисовывает
    if (background && formsDirty()) return;
    const view = $('#view');
    // «Игра» — на всю ширину экрана
    view.classList.toggle('view--wide', state.tab === 'game' || state.tab === 'scheme' || ['factory', 'board', 'pult'].includes(state.tab));
    // В «Игре» кнопки справа внизу — компактные, не закрывают приборы
    document.body.classList.toggle('in-game', state.tab === 'game');
    document.body.classList.toggle('in-scheme', state.tab === 'scheme');
    document.body.classList.toggle('in-factory', ['factory', 'board', 'pult'].includes(state.tab));
    syncGameDock();
    if (state.tab === 'overview') view.innerHTML = renderOverview();
    if (state.tab === 'fleet') {
      view.innerHTML = renderFleet();
      if (!isGuest()) { vehicles.afterRender(); deals.afterRender(); }
    }
    if (state.tab === 'calendar') {
      // Фоновое обновление не сбрасывает прокрутку календаря
      const old = view.querySelector('.cal');
      const left = old ? old.scrollLeft : 0;
      view.innerHTML = renderCalendar();
      const jump = state.calJump;
      state.calJump = null;
      calendarAfterRender(jump ?? left);
    }
    if (state.tab === 'home') view.innerHTML = myDay.render();
    if (state.tab === 'requests') { view.innerHTML = renderRequests(); reqcrm.afterRender(); }
    if (state.tab === 'site') view.innerHTML = renderSite();
    if (state.tab === 'server') renderServer();
    if (state.tab === 'scheme') scheme.mount(view);
    if (state.tab === 'journal') renderJournal();
    if (state.tab === 'access') view.innerHTML = access.render();
    if (state.tab === 'finance') view.innerHTML = finance.render();
    // «Переписки»: в «Без заявки», пока раскрыт диалог или идёт разбор, фоновое обновление вкладку не трогает
    if (state.tab === 'bots' && (!view.querySelector('.bt') || bots.canRefresh())) view.innerHTML = bots.render();
    // «Персонал»: пока открыта карточка сотрудника — фоновое обновление вкладку не трогает
    if (state.tab === 'team' && (!view.querySelector('.tm') || team.canRefresh())) view.innerHTML = team.render();
    // «Логистика»: пока раскрыт курьер — фоновое обновление вкладку не трогает
    if (state.tab === 'logistics' && (!view.querySelector('.lg') || logistics.canRefresh())) view.innerHTML = logistics.render();
    // «ТВ»: карточки экран обновляет сам (tvboard.js), общее обновление его не перерисовывает
    if (state.tab === 'board' && (!background || !view.querySelector('.tvb'))) view.innerHTML = tvBoard.render();
    // «Пульт» обновляет себя сам (pult.js)
    if (state.tab === 'pult' && (!background || !view.querySelector('.pult'))) view.innerHTML = pult.render();
    // «Завод»: пока вписывают свои даты — фоновое обновление экран не трогает
    if (state.tab === 'factory' && (!view.querySelector('.fa') || factory.canRefresh())) view.innerHTML = factory.render();
    // «Аналитик»: пока раскрыт список или идёт действие — фоновое обновление вкладку не трогает
    if (state.tab === 'analyst' && (!view.querySelector('.an') || analyst.canRefresh())) view.innerHTML = analyst.render();
    // «Правила»: пока правят пункт или таблицу предоплаты — фоновое обновление вкладку не трогает
    if (state.tab === 'rules' && (!view.querySelector('.rl') || rules.canRefresh())) view.innerHTML = rules.render();
    if (state.tab === 'crm') view.innerHTML = crm.render();
    // Во время правки источника фоновое обновление вкладку не трогает (не теряем введённое)
    if (state.tab === 'marketing' && (!view.querySelector('.mk') || marketing.canRefresh())) { view.innerHTML = marketing.render(); marketing.mount(); }
    // Прайс: пока есть несохранённые правки цен, фоновое обновление вкладку не трогает
    if (state.tab === 'price' && isGuest()) { if (!view.querySelector('.gs') || guest.canRefresh()) view.innerHTML = guest.render(); }
    else if (state.tab === 'price' && (!view.querySelector('.pr') || price.canRefresh())) { view.innerHTML = price.render(); price.afterRender(); }
    // Тикеты: пока сотрудник пишет, фоновое обновление вкладку не трогает
    if (state.tab === 'tickets' && (!view.querySelector('.tk') || tickets.canRefresh())) view.innerHTML = tickets.render();
    if (state.tab === 'ops') view.innerHTML = ops.render();
    if (state.tab === 'service') view.innerHTML = service.render();
    if (state.tab === 'cabinet' && (!view.querySelector('.cab') || cabinet.canRefresh())) view.innerHTML = cabinet.render();
    if (state.tab === 'invest' && (!view.querySelector('.inv') || investor.canRefresh())) view.innerHTML = investor.render();
    if (state.tab === 'settings' && (!view.querySelector('.set') || settings.canRefresh())) view.innerHTML = settings.render();
    if (state.tab === 'docs' && (!view.querySelector('.dc') || docs.canRefresh())) view.innerHTML = docs.render();
    // «Игра» живёт своей жизнью: подключаем один раз, фоновые обновления её не трогают
    if (state.tab === 'game' && !view.querySelector('.gm')) mountGame(view);
    // Роли не открыт ни один раздел — подсказка вместо пустого экрана
    if (!tabs().length) view.innerHTML = `<div class="empty">${esc(t('app.noSections'))}</div>`;
  }

  /* ------------------------------------- Формы: черновики и защита от обновления */

  // Пока в форме раздела есть несохранённый ввод, фоновое обновление (возврат на
  // вкладку браузера, таймер раз в 2 минуты) раздел не перерисовывает — обновляются
  // только счётчики на вкладках. Ввод сохраняется черновиком в этом браузере: если
  // раздел всё же перерисовали (перешли в другой раздел, обновили страницу, ошибка
  // сохранения), поля заполнятся снова. Черновик стирается после сохранения, по
  // «Отмена» и «Очистить», при выходе из портала; хранится не дольше 7 дней.
  const DRAFT_PREFIX = 'jm_draft:';
  const DRAFT_MS = 7 * 24 * 3600 * 1000;
  // Не черновики: калькулятор и массовые правки прайса, лимит трафика, вход по коду
  const NO_DRAFT = '[data-nodraft], [data-pr-calc], [data-pr-bulk], [data-pr-copy], #srv-settings, [data-set-wabot-pair], [data-set-wa-pair]';
  const NO_DRAFT_TYPES = new Set(['search', 'file', 'password', 'hidden', 'submit', 'button', 'reset']);
  let lastSubmit = null;

  const formsDirty = () => Boolean(document.querySelector('#view form[data-dirty]'));
  const draftFields = (form) => [...form.elements].filter((el) => el.name && !NO_DRAFT_TYPES.has(el.type));

  /** Ключ черновика: сотрудник + раздел + первая data-метка формы («data-ac-staff=5») */
  function draftKey(form) {
    if (!form || !state.user || form.matches(NO_DRAFT) || !form.closest('#view')) return null;
    const attr = [...form.attributes].find((a) => a.name.startsWith('data-') && a.name !== 'data-dirty');
    return attr ? `${DRAFT_PREFIX}${state.user.email}:${state.tab}:${attr.name}=${attr.value}` : null;
  }

  function readForm(form) {
    const values = {};
    for (const el of draftFields(form)) {
      if (el.type === 'radio') {
        if (el.checked) values[el.name] = el.value;
        else if (!(el.name in values)) values[el.name] = null;
      } else if (el.type === 'checkbox') values[el.name] = el.checked;
      else if (el.tagName === 'SELECT' && el.multiple) values[el.name] = [...el.selectedOptions].map((o) => o.value);
      else values[el.name] = el.value;
    }
    return values;
  }

  function writeForm(form, values) {
    for (const el of draftFields(form)) {
      if (!(el.name in values)) continue;
      const v = values[el.name];
      if (el.type === 'radio') el.checked = el.value === v;
      else if (el.type === 'checkbox') el.checked = Boolean(v);
      else if (el.tagName === 'SELECT' && el.multiple) for (const o of el.options) o.selected = (v || []).includes(o.value);
      else el.value = v ?? '';
    }
  }

  /** Все поля черновика совпадают с тем, что сейчас в форме */
  const sameAs = (current, draft) => Object.keys(draft).every((k) => JSON.stringify(current[k] ?? null) === JSON.stringify(draft[k] ?? null));

  function draftGet(key) {
    try {
      const d = JSON.parse(localStorage.getItem(key) || 'null');
      if (d && Date.now() - d.at < DRAFT_MS && d.values) return d;
      if (d) localStorage.removeItem(key);
    } catch { /* хранилище недоступно */ }
    return null;
  }
  function draftSet(key, values) {
    try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), values })); } catch { /* хранилище недоступно или полно */ }
  }
  function draftDrop(key) {
    try { localStorage.removeItem(key); } catch { /* хранилище недоступно */ }
  }
  function dropAllDrafts() {
    try { for (const k of Object.keys(localStorage)) if (k.startsWith(DRAFT_PREFIX)) localStorage.removeItem(k); } catch { /* хранилище недоступно */ }
  }

  /** Сотрудник что-то ввёл: форма «грязная», через 0,3 с — черновик */
  const draftTimers = new WeakMap();
  function onDraftInput(event) {
    const el = event.target;
    if (!el.name || NO_DRAFT_TYPES.has(el.type)) return;
    const form = el.form;
    const key = draftKey(form);
    if (!key) return;
    form.dataset.dirty = '1';
    clearTimeout(draftTimers.get(form));
    draftTimers.set(form, setTimeout(() => {
      // Пока ждали, сотрудник вышел или форму убрали — не пишем
      if (!form.isConnected || draftKey(form) !== key) return;
      const values = readForm(form);
      // Вернули всё, как было, — черновик не нужен
      if (form.draftInitial && sameAs(form.draftInitial, values)) {
        draftDrop(key);
        delete form.dataset.dirty;
      } else draftSet(key, values);
    }, 300));
  }

  /** Новые формы в разделе: запоминаем исходные значения и, если есть черновик, заполняем им */
  function scanForms() {
    for (const form of document.querySelectorAll('#view form')) {
      if (form.draftSeen) continue;
      form.draftSeen = true;
      const key = draftKey(form);
      if (!key) continue;
      form.draftInitial = readForm(form);
      const draft = draftGet(key);
      if (!draft) continue;
      // Черновик совпал с сохранённым — значит, его уже сохранили
      if (sameAs(form.draftInitial, draft.values)) { draftDrop(key); continue; }
      writeForm(form, draft.values);
      form.dataset.dirty = '1';
      form.insertAdjacentHTML('afterbegin', `<p class="draft-note" role="status">📝 ${esc(t('draft.restored'))}
        <button type="button" class="link" data-draft-clear>${esc(t('draft.clear'))}</button></p>`);
    }
    // Форма, которую только что отправили, исчезла — сохранили, черновик больше не нужен
    if (lastSubmit && Date.now() - lastSubmit.at < 15000
      && ![...document.querySelectorAll('#view form')].some((f) => draftKey(f) === lastSubmit.key)) {
      draftDrop(lastSubmit.key);
      lastSubmit = null;
    }
  }

  function bindDrafts() {
    const view = $('#view');
    let scheduled = false;
    new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => { scheduled = false; scanForms(); });
    }).observe(view, { childList: true, subtree: true });
    document.addEventListener('input', onDraftInput, true);
    document.addEventListener('change', onDraftInput, true);
    // Отправка: запоминаем, какую форму сохраняют (раньше, чем её обработает раздел)
    document.addEventListener('submit', (event) => {
      const form = event.target;
      const key = draftKey(form);
      if (!key) return;
      lastSubmit = { key, at: Date.now() };
      // Ввод последних 0,3 с ещё не записан в черновик: пишем сейчас, иначе после
      // сохранения форма вернула бы более старый черновик вместо сохранённого
      clearTimeout(draftTimers.get(form));
      if (form.dataset.dirty) draftSet(key, readForm(form));
    }, true);
    document.addEventListener('click', (event) => {
      const clear = event.target.closest('[data-draft-clear]');
      if (clear) {
        event.preventDefault();
        event.stopPropagation();
        const form = clear.closest('form');
        draftDrop(draftKey(form));
        clear.closest('.draft-note')?.remove();
        form.reset();
        delete form.dataset.dirty;
        return;
      }
      // «Отмена» — ввод не нужен: стираем черновик своей формы (или всех открытых)
      const button = event.target.closest('button');
      if (button && button.closest('#view') && Object.keys(button.dataset).some((k) => /cancel$/i.test(k))) {
        const forms = button.closest('form') ? [button.closest('form')] : [...document.querySelectorAll('#view form[data-dirty]')];
        for (const form of forms) draftDrop(draftKey(form));
      }
    }, true);
  }

  /* ------------------------------------- 🎯 Неуверенность данных (Аналитик, Финансы) */

  // Цель — 0 (решение 14.12): владелец и админ — во вкладке «Аналитик», они же и бухгалтер — в «Финансах».
  // analyst, finance и deals объявлены ниже — к моменту нажатия уже есть
  const unc = window.STAFF_UNC ? window.STAFF_UNC.create({
    api, esc,
    role: () => state.user?.role,
    openCard: (id) => analyst.openCard(id),
    openDeal: (id) => deals.open(Number(id)),
    goTab: (tab) => setTab(tab),
    rerender: () => {
      if (state.tab === 'finance') $('#view').innerHTML = finance.render();
      else if (state.tab === 'analyst') $('#view').innerHTML = analyst.render();
    }
  }) : null;
  // 🧠 Обучение (решения 25.12 и 26.12): владелец и админ, «Настройки → 🧠 Обучение»; в «Аналитике» — вход
  const learn = window.STAFF_LEARN ? window.STAFF_LEARN.create({
    api, esc,
    ruleName: (rule) => { const s = t(`an.r.${rule}`); return s === `an.r.${rule}` ? rule : s; },
    hasCar: (plate) => cars().some((c) => c.plate === plate),
    openCar: (plate) => openVehicle(plate),
    openDeal: (id) => deals.open(Number(id)),
    openChat: (key) => bots.openChat({ key }),
    openTab: () => openLearning('feed'),
    rerender: () => { if (state.tab === 'settings') $('#view').innerHTML = settings.render(); }
  }) : null;
  function openLearning(part) {
    learn.show(part);
    settings.show('learn');
    setTab('settings');
  }
  const seesUnc = () => ['owner', 'admin', 'finance'].includes(state.user?.role);

  /* ------------------------------------------------------ Вкладка «Финансы» */

  const finance = window.STAFF_FINANCE.create({
    openFile: (path) => openFile(path),
    api, t, esc, can,
    unc,
    seesUnc,
    // «💼 Баланс» и итоги вместо двух касс — только владельцу и админу
    isBoss: () => ['owner', 'admin'].includes(state.user?.role),
    locale: () => LOCALES[lang],
    dateTime,
    shortDate: (iso) => shortDate(iso),
    errorText: (err) => ERRORS[err.code] || t('app.loadFailed'),
    openContract: (id) => openContract(id),
    // «Сверка аренд»: номер и окно карточки аренды (deals — ниже, к моменту нажатия уже есть)
    openDeal: (id) => deals.open(Number(id)),
    dealNo: (d) => deals.noOf(d),
    openInvestor: (id) => openInvestor(id),
    rerender: () => { if (state.tab === 'finance') $('#view').innerHTML = finance.render(); }
  });

  /* -------------------------------------------- Вкладка «Боты» и переписка */

  /** Язык распознавания речи для 🎙 — язык портала */
  const SPEECH_LANG = { en: 'en-US', ru: 'ru-RU', th: 'th-TH' };
  /** 🎙 — один на портал (помощник и переписка): на телефоне голос распознаёт наш сервер */
  const mic = window.STAFF_MIC.create({
    api, t, esc,
    server: () => Boolean(state.user && state.user.voice),
    speechLang: () => SPEECH_LANG[lang] || 'en-US',
    voiceLang: () => (SPEECH_LANG[lang] ? lang : null)
  });
  const bots = window.STAFF_BOTS.create({
    api, t, esc, dateTime, mic,
    shortDate: (iso) => shortDate(iso),
    active: () => state.tab === 'bots' && !document.hidden,
    speechLang: () => SPEECH_LANG[lang] || 'en-US',
    setTab: (tab) => setTab(tab),
    // Переписки — с «Ботами»; «Без заявки» (модуль «Диалоги») — с разделом «Диалоги»
    canChats: () => can('bots.view'),
    canDialogs: () => can('dialogs.view'),
    dialogs: () => dialogs,
    openRequests: () => setTab('requests'),
    // «→ заявка #N» у кода с сайта в переписке: открыть карточку (нет в списке — найти по номеру);
    // код без заявки — поиск по коду в «Заявках» (там черновик и «Создать заявку»)
    openRequest: (id) => { setTab('requests'); if (reqcrm.has(id)) reqcrm.openCard(id); else { reqcrm.setSearch(`#${id}`); render(); } },
    searchRequests: (q) => { reqcrm.setSearch(q); setTab('requests'); },
    siteBlock: (list) => reqcrm.siteBlock(list),
    // Заявку взяли себе из переписки — обновить список заявок
    requestsChanged: () => { loadData(); if (state.tab === 'home') myDay.load(true); },
    // Ответили клиенту, взяли или вернули разговор — число на вкладке браузера сразу
    attentionChanged: () => { loadAttention(); },
    rerender: () => {
      if (state.tab !== 'bots') return;
      const view = $('#view');
      // Поиск по диалогам: после перерисовки — курсор на месте
      const search = document.activeElement?.matches?.('[data-bt-search]') ? document.activeElement.selectionStart : null;
      if (view.querySelector('.bt') && !bots.canRefresh()) return;
      view.innerHTML = bots.render();
      if (search !== null) {
        const input = view.querySelector('[data-bt-search]');
        input?.focus();
        input?.setSelectionRange(search, search);
      }
    }
  });

  /* ---------------------------------------------------- Вкладка «Маркетинг» */

  const marketing = window.STAFF_MARKETING.create({
    api, esc, can,
    openCabinet: (id) => openCabinet(id),
    openDeal: (id) => deals.open(Number(id)),
    // Номер заявки — её карточка в «Заявках»; заявки ещё нет в списке (пришла только что) — список освежается и карточка открывается
    openRequest: (id) => {
      setTab('requests');
      if (reqcrm.has(id)) { reqcrm.openCard(id); return; }
      reqcrm.setSearch(`#${id}`); render();
      state.openRequestId = Number(id); loadData();
    },
    openChat: (id) => bots.openChat({ request: Number(id) }),
    canChats: () => can('bots.view'),
    rerender: () => { if (state.tab === 'marketing') { $('#view').innerHTML = marketing.render(); marketing.mount(); } }
  });

  /* -------------------------------------------------------- Вкладка «Прайс» */

  const price = window.STAFF_PRICE.create({
    api, t, esc, can, money, dateTime,
    locale: () => LOCALES[lang],
    openBooking: (prefill) => op.openBooking(prefill),
    seasonName: (name) => (I18N.en[`season.${name}`] ? t(`season.${name}`) : name),
    rerender: () => { if (state.tab === 'price') { $('#view').innerHTML = price.render(); price.afterRender(); } }
  });

  /* ---------------------------------------------- Вкладка «Кабинет» агента */

  const cabinet = window.STAFF_CABINET.create({
    api, t, esc, money, dateTime,
    openBooking: (prefill) => op.openBooking(prefill),
    lang: () => lang,
    locale: () => LOCALES[lang],
    today: () => new Date(Date.now() + TZ_OFFSET_MS).toISOString().slice(0, 10),
    seasonName: (name) => (I18N.en[`season.${name}`] ? t(`season.${name}`) : name),
    // Закрыть просмотр чужого кабинета — вернуться в «Маркетинг»
    closePreview: () => { state.cabinetPreview = null; setTab(state.user?.sourceId ? 'cabinet' : 'marketing'); },
    rerender: () => { if (state.tab === 'cabinet') $('#view').innerHTML = cabinet.render(); }
  });

  /* ------------------------------- Калькулятор одной машины (карточка в «Парке») */

  const carCalc = window.STAFF_CALC.create({
    api, t, esc, money,
    locale: () => LOCALES[lang],
    seasonName: (name) => (I18N.en[`season.${name}`] ? t(`season.${name}`) : name)
  }, { key: 'car', narrow: true });

  function openCarCalc(car) {
    const dlg = $('#calc-dialog');
    carCalc.setCar({ model: car.model || '', plate: car.plate, label: `${carName(car)} · ${car.plate}` });
    $('#calc-title').textContent = t('pr.calc');
    $('#calc-body').innerHTML = carCalc.html({ title: '' });
    if (!dlg.open) dlg.showModal();
  }
  $('#calc-dialog').addEventListener('click', (event) => {
    const dlg = $('#calc-dialog');
    if (event.target === dlg || event.target.closest('[data-close]')) dlg.close();
  });

  /* ------------------------------------------------- Вкладка «Инвестор» */

  // «Вся техника · Наши · 📈 инвестор» в «Парке» и «Календаре» — владельцу и админу
  const parkOwners = window.STAFF_INVESTOR.park({
    api, esc,
    isBoss: () => ['owner', 'admin'].includes(state.user?.role),
    fleet: () => state.fleet,
    cars: () => cars(),
    chosen: () => state.filters.investor,
    openInvestor: (id) => openInvestor(id),
    openCalc: (id) => { finance.showInvestor(id); setTab('finance'); },
    rerender: () => { if (['fleet', 'calendar'].includes(state.tab)) render(); }
  });

  const investor = window.STAFF_INVESTOR.create({
    api, t, esc, money, dateTime, openFile: (path) => openFile(path),
    lang: () => lang,
    locale: () => LOCALES[lang],
    statusName: (status) => STATUS[status] || status,
    today: () => new Date(Date.now() + TZ_OFFSET_MS).toISOString().slice(0, 10),
    // «👁 Глазами инвестора»: закрыли — туда, откуда открыли («Финансы», к инвесторам, или «Доступы»)
    backTo: () => state.investorFrom,
    closePreview: () => {
      const back = state.investorFrom || 'access';
      state.investorPreview = null;
      investor.reset();
      setTab(back);
      if (back === 'finance') requestAnimationFrame(() => document.getElementById('fin-investors')?.scrollIntoView({ block: 'start' }));
    },
    rerender: () => { if (state.tab === 'invest') $('#view').innerHTML = investor.render(); }
  });

  /** Из «Финансов» или «Доступов»: открыть кабинет инвестора (как его видит инвестор) */
  function openInvestor(staffId) {
    if (state.tab !== 'invest') state.investorFrom = state.tab;
    state.investorPreview = staffId;
    investor.reset();
    setTab('invest');
  }

  /** Из «Маркетинга»: открыть кабинет источника (как его видит агент) */
  function openCabinet(sourceId) {
    state.cabinetPreview = sourceId;
    setTab('cabinet');
  }

  /* ------------------------------------------ Вкладка «Ошибки и предложения» */

  /* ------------------------------- «Без заявки» внутри «💬 Переписок» (модуль «Диалоги») */

  const dialogs = window.STAFF_DIALOGS.create({
    api, t, esc, dateTime,
    shortDate: (iso) => shortDate(iso),
    isBoss: () => ['owner', 'admin'].includes(state.user?.role),
    // Ответить клиенту — в переписке «Ботов» (у кого они открыты)
    canChat: () => can('bots.view'),
    openChat: (key) => bots.openChat({ key }),
    attentionChanged: () => { loadAttention(); },
    rerender: () => { if (state.tab === 'bots' && bots.view() === 'dialogs') $('#view').innerHTML = bots.render(); }
  });

  /* ----------------------------------------------------- Вкладка «Персонал» */

  // Настройки ботов — в их карточках в «Персонале» (каналы, стиль, пороги охранника…)
  const panels = window.STAFF_BOTPANELS.create({
    api, t, esc, dateTime,
    shortDate: (iso) => shortDate(iso),
    rerender: () => { if (state.tab === 'team') $('#view').innerHTML = team.render(); },
    reload: () => team.load(),
    openChats: (filter) => { bots.show('chats', filter); setTab('bots'); },
    openStaffLog: (email) => bots.openStaffLog(email)
  });

  const team = window.STAFF_TEAM.create({
    api, t, esc, panels,
    locale: () => LOCALES[lang],
    rerender: () => { if (state.tab === 'team') $('#view').innerHTML = team.render(); }
  });

  /* ------------------------------------------------- Вкладка «🏠 Мой день» */

  // То же, что рабочее место роли в «Игре» (те же данные с сервера), обычным экраном; окна — те же, что из Игры
  const myDay = window.STAFF_HOME.create({
    api, t, esc,
    locale: () => LOCALES[lang],
    lang: () => lang,
    mayOp: (kind) => mayOp(kind),
    hasTab: (id) => tabs().some((x) => x.id === id),
    setTab: (tab) => setTab(tab),
    openRequest: (id) => {
      if ((state.requests || []).some((r) => r.id === Number(id))) return reqcrm.openCard(Number(id));
      state.reqFilter = 'all';
      return setTab('requests');
    },
    takeRequest: async (id) => { await api('/requests/take', { body: { id } }); loadData(); },
    // «Дата выдачи прошла, брони нет»: окно отказа с причиной «Клиент не пришёл» / форма брони, как в карточке заявки
    // «💬 Переписка» — окно переписки в портале; ответил клиенту — заявка его (requestsChanged ниже освежит экран)
    openChat: (id) => bots.openChat({ request: Number(id) }),
    openDeal: (id) => deals.open(Number(id)),
    dealAct: (id, action) => deals.act(Number(id), action).catch(() => deals.open(Number(id))),
    // Бронь из Автопроката с «❓ уточнить» — карточка операции (там «✓ Уточнили»)
    openOpsCard: (id) => ops.openCard(`op${id}`),
    inventoryButton: () => inventory.button(),
    openInventory: () => inventory.open(),
    openVehicle: (plate) => openVehicle(plate),
    openTarget: (target) => gamePortal.openTarget(target),
    openOp: (kind) => op.openKind(kind, {}),
    newContract: () => newContract(),
    openServiceJob: (id) => service.openCard(Number(id)),
    serviceStage: (id, stage) => gamePortal.serviceStage(id, stage),
    rerender: () => { if (state.tab === 'home') $('#view').innerHTML = myDay.render(); }
  });

  /* ---------------------------------------------------- Вкладка «Логистика» */

  const logistics = window.STAFF_LOGISTICS.create({
    api, t, tn, esc,
    locale: () => LOCALES[lang],
    lang: () => lang,
    // «⚙ Правила» и выключенный Диспетчер — во вкладке «Персонал»
    openTeam: (view) => { team.setView(view); setTab('team'); },
    rerender: () => { if (state.tab === 'logistics') $('#view').innerHTML = logistics.render(); }
  });

  /* ---------------------------------------------------- «📺 ТВ» — табло из офиса, карточки нажимаются */

  const tvBoard = window.STAFF_TV.create({
    api, esc,
    photo: (src) => src,
    mayOp: (kind) => mayOp(kind),
    canTake: () => Boolean(state.canWorkRequests),
    canChat: () => can('bots.view') || can('requests.view'),
    takeRequest: async (id) => { await api('/requests/take', { body: { id } }); loadData(); },
    openRequest: (id) => {
      if (reqcrm.has(id)) return reqcrm.openCard(id);
      setTab('requests');
      reqcrm.setSearch(`#${id}`);
      return render();
    },
    openChat: (target) => bots.openChat(target),
    openDeal: (id) => deals.open(Number(id)),
    dealAct: (id, action) => deals.act(Number(id), action).catch(() => deals.open(Number(id))),
    cancelDeal: (id) => deals.cancel(Number(id)),
    openVehicle: (plate) => openVehicle(plate)
  });

  /* ---------------------------------------------------- «🧭 Пульт» — диспетчерский экран */

  const pult = window.STAFF_PULT.create({
    api, esc,
    photo: (src) => src,
    openRequest: (id) => {
      if (reqcrm.has(id)) return reqcrm.openCard(id);
      setTab('requests');
      reqcrm.setSearch(`#${id}`);
      return render();
    },
    openChat: (target) => bots.openChat(target),
    openDeal: (id) => deals.open(Number(id)),
    openVehicle: (plate) => openVehicle(plate),
    openOp: (kind, prefill) => op.openKind(kind, prefill)
  });

  /* ---------------------------------------------------- «🏭 Завод» — весь бизнес одной схемой */

  const factory = window.STAFF_FACTORY.create({
    api, t, esc,
    problemItem: (p) => problemItem(p),
    back: () => setTab('overview'),
    openRequest: (id) => {
      if (reqcrm.has(id)) return reqcrm.openCard(id);
      document.getElementById('fa-dialog')?.close();
      setTab('requests');
      reqcrm.setSearch(`#${id}`);
      return render();
    },
    // Кнопки блоков: в раздел, где это правят
    go: (to) => {
      if (to === 'dialogs') { bots.show('dialogs'); return setTab('bots'); }
      if (to === 'inventory') return inventory.open();
      if (to === 'learn') return openLearning('odd');
      if (to === 'free') { state.filters = { q: '', type: 'all', status: 'free', investor: 'all' }; return setTab('fleet'); }
      return setTab(to);
    },
    rerender: () => {
      if (state.tab === 'factory') $('#view').innerHTML = factory.render();
      if (state.tab === 'overview') factory.paintPreview();
    }
  });
  /** Завод в «Обзоре» виден сразу, в уменьшенном виде (владелец и админ); весь экран — «Подробнее» */
  const seesFactory = () => tabs().some((x) => x.id === 'factory');
  const factoryPreview = () => (seesFactory() ? factory.preview() : '');

  /* ------------------------------------------- «📥 Перенос из Автопроката» (скриншоты) */

  const wsi = window.STAFF_WSIMPORT.create({
    api, t, esc,
    apiBase: API,
    locale: () => LOCALES[lang],
    // Владелец, админ и менеджеры (решение владельца 17.12)
    canUse: () => ['owner', 'admin', 'manager'].includes(state.user?.role),
    uploadImage: (url, blob) => uploadImage(url, blob),
    // Скриншот — до 2000 px по большей стороне, JPEG (мелкий текст Автопроката читается)
    prepareShot: async (file) => {
      const canvas = await shrink(file, 2000);
      return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    },
    openVehicle: (plate) => openVehicle(plate),
    openOpsCard: (id) => ops.openCard(`op${id}`),
    afterChange: () => loadData()
  });

  /* ------------------------------------------- «📋 Инвентаризация» парка по фото */

  const inventory = window.STAFF_INVENTORY.create({
    api, t, esc,
    apiBase: API,
    locale: () => LOCALES[lang],
    // Любой свой сотрудник (сервер: inventory.js, mayInventory)
    canUse: () => Boolean(state.user?.inventory),
    isBoss: () => ['owner', 'admin'].includes(state.user?.role),
    uploadImage: (url, blob) => uploadImage(url, blob),
    // До 2000 px: номер на табличке читается, а фото грузится быстро. С меткой: повтор того же файла не читаем
    prepareShot: (file) => shotWithMark(file, 2000),
    makeThumb: async (blob) => {
      const canvas = await shrink(blob, 360);
      const small = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.75));
      freeImage(canvas);
      return small;
    },
    openVehicle: (plate) => openVehicle(plate),
    afterChange: () => { if (state.tab === 'home') myDay.load?.(true); }
  });

  /* ---------------------------------------------------- Вкладка «🔎 Аналитик» */

  const analyst = window.STAFF_ANALYST.create({
    api, t, tn, esc, unc, learn, wsi,
    locale: () => LOCALES[lang],
    lang: () => lang,
    openVehicle: (plate) => openVehicle(plate),
    openFile: (path) => openFile(path),
    // Карточка Аналитика ⑦ (модель, пауза, инструкция) — во вкладке «Персонал»
    openTeamMember: (key) => { team.openMember(key); setTab('team'); },
    // «Да» по статусу, которого нет в портале: обычное окно с машиной и датами (решение 13.12)
    openBooking: (prefill) => op.openBooking(prefill),
    // Деньги из сообщения группы: «Внести» — окно «＋ Операция» с суммой (сохранили — formSaved закрывает вопрос)
    openOp: (kind, prefill) => op.openKind(kind, prefill),
    openStatus: (vehicleId, kind, prefill, onSaved) => vehicles.openStatus(vehicleId, kind, prefill, async (r) => { await loadData(); onSaved?.(r); }),
    // «Брони нет» у брони из «＋ Операция»: карточка операции сразу в режиме отмены (там предоплата)
    openOpsCard: (id, mode) => ops.openCard(id, { mode }),
    // Окно вопроса из «Обзора»: «Открыть во вкладке» и обновление «Обзора» и ⚠ после ответа
    openTab: () => { document.getElementById('warn-dialog')?.close(); setTab('analyst'); },
    afterModal: () => { unc?.refresh(); loadData(); },
    rerender: () => { if (state.tab === 'analyst') $('#view').innerHTML = analyst.render(); }
  });

  /* ------------------------------------------------- Вкладка «📚 Правила компании» */

  const rules = window.STAFF_RULES.create({
    api, esc,
    me: () => state.user,
    rerender: () => { if (state.tab === 'rules') $('#view').innerHTML = rules.render(); renderTabs(); }
  });

  const tickets = window.STAFF_TICKETS.create({
    api, t, esc, dateTime,
    apiBase: API,
    lang: () => lang,
    userName: () => state.user?.name || state.user?.email || '',
    prevTab: () => state.prevTab || null,
    tabTitle: (id) => t(`tab.${id}`),
    uploadImage: (url, blob) => uploadImage(url, blob),
    // Скриншот уменьшаем в браузере (до 2000 px по большей стороне) и сжимаем в JPEG
    prepareShot: async (file) => {
      const canvas = await shrink(file, 2000);
      return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    },
    onBadge: (count, handler) => setTicketsBadge(count, handler),
    rerender: () => { if (state.tab === 'tickets') $('#view').innerHTML = tickets.render(); }
  });

  /* ------------------------------------------------ Вкладка «Схема» */

  const scheme = window.STAFF_SCHEME.create({
    api, t, tn, esc, dateTime,
    lang: () => lang,
    hasTab: (id) => tabs().some((x) => x.id === id),
    tabName: (id) => t(`tab.${id}`),
    setTab: (id) => setTab(id),
    onAuth: (err) => showLogin('email', err.code === 'no_access' ? ERRORS.no_access : '')
  });
  // Станция с клавиатуры: Enter / пробел открывают её карточку
  document.addEventListener('keydown', (event) => {
    if (state.tab === 'scheme') scheme.onKey(event);
    if (state.tab === 'service') service.onKey(event);
  });

  /* -------------------------------------------- Просмотр фото крупно */

  // Любая миниатюра (договор, операция, архив техники): нажал — фото на весь экран;
  // нажал на фото — в натуральную величину (рассмотреть номер, царапину); ‹ › и свайп — соседние
  // Видео из рабочей группы (плитка с ▶, data-video) — в том же просмотре, играет со звуком
  function openLightbox(img) {
    const group = img.closest('[data-zoom-group], .dc-thumbs');
    const list = group ? [...group.querySelectorAll('img, [data-video]')].filter((el) => !el.closest('[data-video]') || el.matches('[data-video]')) : [img];
    let i = Math.max(0, list.indexOf(img));
    let dlg = document.getElementById('lightbox');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'lightbox';
      dlg.className = 'lightbox';
      document.body.appendChild(dlg);
    }
    dlg.innerHTML = `<div class="lb-stage"><img class="lb-img" alt=""><video class="lb-img lb-video" controls playsinline hidden></video></div>
      <button type="button" class="lb-btn lb-close" aria-label="${esc(t('vh.close'))}">×</button>
      ${list.length > 1 ? '<button type="button" class="lb-btn lb-prev" aria-label="‹">‹</button><button type="button" class="lb-btn lb-next" aria-label="›">›</button>' : ''}
      <div class="lb-count"></div>`;
    const stage = dlg.querySelector('.lb-stage');
    const big = dlg.querySelector('img.lb-img');
    const vid = dlg.querySelector('.lb-video');
    const show = () => {
      const video = list[i].dataset?.video;
      vid.pause();
      big.hidden = Boolean(video);
      vid.hidden = !video;
      if (video) {
        big.removeAttribute('src');
        vid.src = video;
        vid.play().catch(() => { /* браузер не дал включить сам — есть кнопка ▶ */ });
      } else {
        vid.removeAttribute('src');
        // Миниатюра знает адрес самого фото — показываем его
        big.src = list[i].dataset?.full || list[i].currentSrc || list[i].src;
      }
      stage.classList.remove('is-zoomed');
      dlg.querySelector('.lb-count').textContent = list.length > 1 ? `${i + 1} / ${list.length}` : '';
    };
    const step = (d) => { i = (i + d + list.length) % list.length; show(); };
    dlg.onclose = () => { vid.pause(); vid.removeAttribute('src'); };
    dlg.onclick = (e) => {
      if (e.target.closest('.lb-close') || e.target === stage || e.target === dlg) { dlg.close(); return; }
      if (e.target.closest('.lb-prev')) { step(-1); return; }
      if (e.target.closest('.lb-next')) { step(1); return; }
      if (e.target === big) stage.classList.toggle('is-zoomed');
    };
    dlg.onkeydown = (e) => { if (e.key === 'ArrowLeft') step(-1); if (e.key === 'ArrowRight') step(1); };
    let x0 = null;
    stage.ontouchstart = (e) => { x0 = e.touches.length === 1 && !stage.classList.contains('is-zoomed') ? e.touches[0].clientX : null; };
    stage.ontouchend = (e) => {
      if (x0 === null || list.length < 2) return;
      const dx = e.changedTouches[0].clientX - x0;
      if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1);
    };
    show();
    dlg.showModal();
  }
  /**
   * Файл в новом окне (PDF, чек, файл отчёта, фото группы). На телефоне портал — приложение, а новое окно —
   * обычный браузер, где входа нет. Поэтому сначала берём у сервера ссылку на 10 минут на этот файл
   */
  async function openFile(path) {
    let url;
    try {
      url = (await api('/file-link', { body: { path } })).url;
    } catch (err) {
      alert(`${t('app.fileFail')} (${err.code || err.message})`);
      return;
    }
    const win = window.open(url, '_blank');
    if (win) { try { win.opener = null; } catch { /* окно другого браузера */ } } else location.href = url;
  }
  document.addEventListener('click', (event) => {
    const a = event.target.closest?.('a[href^="/api/staff/"][target="_blank"]');
    if (!a || event.defaultPrevented) return;
    event.preventDefault();
    openFile(a.getAttribute('href').slice('/api/staff'.length));
  });
  document.addEventListener('click', (event) => {
    const img = event.target.closest?.('.dc-thumb img, img[data-zoom], [data-video]');
    if (!img || img.closest('#lightbox')) return;
    event.preventDefault();
    event.stopPropagation();
    openLightbox(img);
  }, true);

  /* ------------------------------------ Быстрый выбор клиента из базы */

  const pick = window.STAFF_PICK.create({ api, t, esc });

  /* ------------------------------------------------------ «＋ Операция» */

  // Кто какие операции проводит — вкладка «Доступы»: аренда, сервис, деньги (как на сервере)
  const mayOp = (kind) => {
    // Аренда — четыре права: бронь, выдача (ещё нужны «Документы: меняет»), возврат, продление и замена
    const RENT = { booking: 'op_booking.edit', issue: 'op_issue.edit', return: 'op_return.edit', swap: 'op_extend.edit', extend: 'op_extend.edit' };
    if (RENT[kind]) return can(RENT[kind]) && (kind !== 'issue' || can('docs.edit'));
    if (kind === 'service') return can('op_service.edit');
    if (kind === 'expense') return can('op_service.edit') || can('op_money.edit');
    if (['income', 'deposit_refund', 'payout'].includes(kind)) return can('op_money.edit');
    return false;
  };
  const anyOp = () => ['booking', 'issue', 'return', 'swap', 'extend', 'service', 'expense', 'income', 'deposit_refund', 'payout'].some(mayOp);
  // «🧮 Расчёт» брони — один вид в «Операциях», «Парке» и «Заявках» (web/staff/bookcalc.js)
  const seasonNameOf = (name) => (I18N.en[`season.${name}`] ? t(`season.${name}`) : name);
  const bookCalc = (calc) => window.STAFF_BOOKCALC?.html(calc, { t, esc, money, seasonName: seasonNameOf }) || '';

  const op = window.STAFF_OP.create({
    api, t, esc, dateTime, money, pick,
    isBoss: () => ['owner', 'admin'].includes(state.user?.role),
    seasonName: seasonNameOf,
    lang: () => lang,
    mayOp,
    // Агент вне офиса: бронь только свободной техники, свои клиенты
    external: () => Boolean(state.user?.external),
    vehicles: () => state.fleet?.vehicles || [],
    // «Где вернули» при возврате: стоянки из «Парка»
    parkings: () => state.fleet?.parkings || [],
    freeToday: () => freeVehicles(bkkToday(), bkkToday()),
    // Что с техникой сейчас (статус, арендатор) — для поиска в «С кем»
    car: (vehicleId) => cars().find((c) => c.vehicleId === vehicleId) || null,
    prepareShot: (file) => shotWithMark(file, 1600),
    uploadImage: (url, blob) => uploadImage(url, blob),
    newContractFromDraft: (draft) => { setTab('docs'); docs.openNewFromDraft(draft); },
    openContract: (id) => openContract(id),
    // «📚 Правила» из формы брони — сразу нужный раздел
    openRules: (sec) => { rules.setSection(sec); setTab('rules'); },
    // Подтвердили — статусы и документы поменялись
    onApplied: () => { deals.forget(); loadData(); if (state.tab === 'docs') docs.load(); if (state.tab === 'finance') finance.load(); analyst.formSaved(); },
    onClosed: () => { refreshOpBadge(); analyst.formClosed(); },
    onContext: (c) => pulse.setOp(c)
  });

  /* ------------------------------------- Заявка как сделка: этапы, кнопки, доска */

  const reqcrm = window.STAFF_REQCRM.create({
    api, t, esc, dateTime, money, bookCalc,
    shortDate: (iso) => shortDate(iso),
    requests: () => state.requests || [],
    tasks: () => state.tasks || [],
    assignees: () => state.assignees || [],
    me: () => state.user?.email || '',
    renderCard: (r) => renderRequest(r),
    canWork: () => Boolean(state.canWorkRequests),
    openBooking: (prefill) => op.openBooking(prefill),
    newContract: (prefill) => newContract(prefill),
    openContract: (id) => openContract(id),
    // «📨 Предложить клиенту» (⛔ Вариант заняли) — переписка с готовым текстом в строке ввода
    openChatDraft: (id, draft) => bots.openChat({ request: Number(id), draft }),
    reload: async () => { await loadData(); render(); },
    rerender: () => render(),
    flash: (text) => { state.reqFlash = text; render(); setTimeout(() => { if (state.reqFlash === text) { state.reqFlash = null; render(); } }, 6000); }
  });

  /* ------------------------------------------------------ «Операции» */

  const ops = window.STAFF_OPS.create({
    api, t, esc, dateTime, money, bookCalc,
    lang: () => lang,
    vehicles: () => state.fleet?.vehicles || [],
    rerender: () => { if (state.tab === 'ops') $('#view').innerHTML = ops.render(); },
    openContract: (id) => openContract(id),
    newContract: (prefill) => newContract(prefill),
    canDocs: () => can('docs.edit'),
    // Отменили или поменяли — статусы и деньги поменялись
    onChanged: () => { deals.forget(); loadData(); }
  });

  /* ------------------------------------------------------ «🔧 Сервис» */

  const service = window.STAFF_SERVICE.create({
    api, t, esc, dateTime,
    lang: () => lang,
    vehicles: () => state.fleet?.vehicles || [],
    // Перерисовать вкладку и значок новых заявок на кнопке
    rerender: () => { if (state.tab === 'service') $('#view').innerHTML = service.render(); if (state.user) renderTabs(); },
    // Статус техники мог поменяться («в ремонте» / «свободна») — освежить «Парк», календарь и заявки
    onChanged: () => { deals.forget(); loadData(); },
    // Заказ запчастей: «💸 Внести расход» — «＋ Операция» с машиной и суммой
    openOp: (kind, prefill) => op.openKind(kind, prefill),
    mayExpense: () => mayOp('expense')
  });

  /* ------------------------------------------- Роль «Гость»: карточки «Парка» и «Прайс» */

  const guest = window.STAFF_GUEST.create({
    api, t, esc, money,
    locale: () => LOCALES[lang],
    seasonName: (name) => seasonName(name),
    typeName: (type) => TYPE_ONE[type] || '',
    shortDate: (iso) => shortDate(iso),
    loading: () => loadingBox(),
    rerender: () => { if (state.tab === 'price' && isGuest()) $('#view').innerHTML = guest.render(); }
  });
  const priceTab = () => (isGuest() ? guest : price);

  /* ------------------------------------------- «Помощник» сотрудников (кнопка ✨) */

  const assistant = window.STAFF_ASSISTANT.create({
    api, t, esc, mic,
    signedIn: () => Boolean(state.user) && !isGuest(),
    user: () => state.user?.email || null,
    // Личный вид: помощник кнопкой ✨ или строкой ввода внизу экрана
    mode: () => state.user?.prefs?.assistant || 'button',
    setMode: async (mode) => {
      const r = await api('/prefs', { body: { assistant: mode } });
      if (state.user) state.user.prefs = r.prefs;
      renderOpButton();
    },
    tab: () => state.tab,
    speechLang: () => ({ en: 'en-US', ru: 'ru-RU', th: 'th-TH' }[lang] || 'en-US'),
    setTab: (tab) => setTab(tab),
    reload: () => loadData()
  });

  /**
   * Кнопки справа внизу — на всех вкладках, стопкой сверху вниз:
   *   🎮 «Гейм-мод» (кому открыта «Игра») · ✨ «Помощник» (если он кнопкой, а не строкой) · ＋ «Операция».
   * Число на «＋» — открытые операции (например, начатые на телефоне).
   */
  function renderOpButton() {
    let dock = document.getElementById('fab-dock');
    if (!dock) {
      dock = document.createElement('div');
      dock.id = 'fab-dock';
      dock.className = 'fab-dock';
      document.body.appendChild(dock);
    }
    const asBtn = assistant.renderButton();
    if (!state.user) { dock.innerHTML = ''; return; }
    const buttons = [];
    // 🎮 — у всех, кому открыта «Игра»: у каждой роли своё рабочее место
    if (gameOn()) {
      const game = document.createElement('button');
      game.type = 'button';
      game.id = 'game-fab';
      game.className = 'dock-btn game-fab';
      game.innerHTML = `🎮 <span class="dock-btn__label">${esc(t('gm.mode'))}</span>`;
      game.setAttribute('aria-label', t('gm.mode'));
      game.addEventListener('click', () => (state.tab === 'game' && gameFull.on ? leaveGame() : setTab('game')));
      buttons.push(game);
    }
    if (asBtn) buttons.push(asBtn);
    if (anyOp()) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'op-fab';
      btn.className = 'dock-btn op-fab';
      btn.addEventListener('click', () => op.open());
      btn.innerHTML = `＋ <span class="dock-btn__label op-fab__label">${esc(t('op.title'))}</span><span class="op-fab__n" hidden></span>`;
      btn.setAttribute('aria-label', t('op.title'));
      buttons.push(btn);
    }
    dock.replaceChildren(...buttons);
    syncGameDock();
    // Есть кнопки справа — строка помощника (если она) оставляет им место
    document.body.classList.toggle('has-dock', buttons.length > 0);
    refreshOpBadge();
  }
  async function refreshOpBadge() {
    const btn = document.getElementById('op-fab');
    if (!btn || op.isOpen() || document.hidden) return;
    const n = await op.count();
    const badge = btn.querySelector('.op-fab__n');
    if (badge) { badge.hidden = !n; badge.textContent = n; }
  }

  /* -------------------------------------------------- Вкладка «Документы» */

  const docs = window.STAFF_DOCS.create({
    api, t, esc, money, dateTime, pick, pushStep, popStep, openFile: (path) => openFile(path),
    // Машина из «Парка» (заказанные запчасти — плашка при выдаче)
    car: (vehicleId) => cars().find((c) => c.vehicleId === vehicleId) || null,
    freeVehicles: (from, to, type) => freeVehicles(from, to, type),
    lang: () => lang,
    requests: () => state.requests,
    uploadImage: (url, blob) => uploadImage(url, blob),
    prepareShot: (file) => shotWithMark(file, 1600),
    rerender: () => { if (state.tab === 'docs') $('#view').innerHTML = docs.render(); }
  });

  /* ----------------------------------------------- Вкладка «Настройки» (админ) */

  const settings = window.STAFF_SETTINGS.create({
    api, esc, dateTime, learn,
    isAdmin: () => can('access.admin'),
    // Поменяли вид портала себе — обновить профиль и кнопки
    refreshMe: async () => { try { const r = await api('/me'); state.user = r.user; renderOpButton(); } catch { /* в следующий раз */ } },
    rerender: () => { if (state.tab === 'settings') $('#view').innerHTML = settings.render(); }
  });

  /* ------------------------- Карточки брони, аренды и сервиса (deals.js) */

  const deals = window.STAFF_DEALS.create({
    api, esc, money, dateTime, bookCalc,
    // Бронь только в Автопрокате — «📷 По скриншоту» (перенос в портал)
    wsiButton: (plate, from) => wsi.button(plate, from),
    statusName: (status) => STATUS[status] || status,
    canBook: () => mayOp('booking'),
    canDocs: () => can('docs.view') || can('docs.edit'),
    canCrm: () => can('crm.view'),
    openContract: (id) => openContract(id),
    openClient: (id) => openClient(id),
    openVehicle: (plate) => openVehicle(plate),
    reloadFleet: async () => { await loadData(); render(); },
    // Этап 2 — кнопки в карточке: готовые формы «＋ Операция», договор, «Операции»
    mayOp: (kind) => mayOp(kind),
    canIssue: () => can('docs.edit'),
    openOp: (kind, prefill) => op.openKind(kind, prefill),
    newContract: (prefill) => newContract(prefill),
    openOpsCard: (id, mode) => ops.openCard(id, { mode })
  });

  /* ---------------------------------------------------------- Вкладка «CRM» */

  const crm = window.STAFF_CRM.create({
    // Брони и аренды клиента — карточками
    dealsBlock: (list) => deals.clientBlock(list),
    api, esc, can, pushStep, popStep,
    isBoss: () => ['owner', 'admin'].includes(state.user?.role),
    today: () => bkkToday(),
    canSetStatus: () => Boolean(state.fleet?.canSetStatus),
    canDocsEdit: () => can('docs.edit'),
    openVehicle: (plate) => openVehicle(plate),
    openContract: (id) => openContract(id),
    newContract: (prefill) => newContract(prefill),
    // Смена статуса техники из карточки клиента (окно «Парка»)
    openStatus: (vehicleId, kind, prefill, onSaved) => vehicles.openStatus(vehicleId, kind, prefill, async (r) => { await loadData(); onSaved?.(r); }),
    freeVehicles: (from, to, type) => freeVehicles(from, to, type),
    rerender: () => { if (state.tab === 'crm') $('#view').innerHTML = crm.render(); }
  });

  /** Свободная на даты техника (по занятости портала): [{ vehicleId, model, plate, price }] */
  function freeVehicles(from, to, type = 'all') {
    const a = Date.parse(`${from}T00:00:00+07:00`);
    const b = Date.parse(`${to}T00:00:00+07:00`) + DAY_MS;
    if (!(b > a)) return [];
    return cars().filter((c) => c.vehicleId && (type === 'all' || c.type === type) && !c.needsRepair && c.status !== 'service')
      .filter((c) => !(c.segments || []).some((s) => Date.parse(s.from) < b && Date.parse(s.to) > a))
      .map((c) => ({ vehicleId: c.vehicleId, model: carName(c), plate: c.plate, price: state.fleet?.tariffs?.[c.id]?.tiers?.find(Boolean) || null }))
      .sort((x, y) => x.model.localeCompare(y.model));
  }

  /* ------------------------------------------------------ Вкладка «Доступы» */

  const access = window.STAFF_ACCESS.create({
    api, t, esc,
    openInvestor: (id) => openInvestor(id),
    dateTime,
    errorText: (err) => ERRORS[err.code] || t('md.saveFailed'),
    rerender: () => { if (state.tab === 'access') $('#view').innerHTML = access.render(); }
  });

  /* ------------------------------------------------------ Вкладка «Журнал» */

  const bangkokDate = (iso) => new Date(Date.parse(iso) + TZ_OFFSET_MS).toISOString().slice(0, 10);
  const journal = window.STAFF_JOURNAL.create({
    api, t, tn, esc, can,
    locale: () => LOCALES[lang],
    time: (iso) => fmtTime.format(new Date(iso)),
    dateTime,
    shortDate,
    weekday: (isoDate) => fmtWeekday.format(new Date(`${isoDate}T00:00:00Z`)),
    dayLabel: (iso) => { const d = bangkokDate(iso); return `${fmtWeekday.format(new Date(`${d}T00:00:00Z`))}, ${shortDate(d)}`; },
    rerender: () => { if (state.tab === 'journal') renderJournal(); },
    signedOut: (err) => showLogin('email', err.code === 'no_access' ? ERRORS.no_access : ''),
    errorText: (err) => {
      if (ERRORS[err.code]) return ERRORS[err.code];
      const own = t(`jr.err.${err.code}`);
      return own === `jr.err.${err.code}` ? t('md.saveFailed') : own;
    }
  });

  /** Перерисовка журнала с сохранением курсора в поле поиска */
  function renderJournal() {
    const active = document.activeElement;
    const typing = active?.matches?.('[data-jr-search]') ? active.selectionStart : null;
    $('#view').innerHTML = journal.render();
    if (typing !== null) {
      const input = document.querySelector('[data-jr-search]');
      if (input) { input.focus(); input.setSelectionRange(typing, typing); }
    }
  }

  /* -------------------------------------------------- Вкладка «Сервер» */

  const cockpitHelpers = () => ({
    t, tn, esc, lang, locale: LOCALES[lang],
    dateTime, shortDate, time: (iso) => fmtTime.format(new Date(iso))
  });

  /**
   * Приборы перерисовываем целиком, а форму лимита — только если в ней
   * сейчас ничего не вводят (иначе обновление каждые 10 секунд сбивало бы ввод)
   */
  function renderServer() {
    const view = $('#view');
    let panel = view.querySelector('#cockpit');
    let form = view.querySelector('#srv-settings-box');
    if (!panel || !form) {
      view.innerHTML = '<div id="cockpit"></div><div id="srv-settings-box"></div>';
      panel = view.querySelector('#cockpit');
      form = view.querySelector('#srv-settings-box');
    }
    panel.innerHTML = window.STAFF_COCKPIT.render(state.server, { failed: state.serverFailed, helpers: cockpitHelpers() });
    if (!form.contains(document.activeElement) || !form.firstElementChild) {
      form.innerHTML = window.STAFF_COCKPIT.settings(state.server, state.serverStatus, cockpitHelpers());
    }
  }

  async function loadServer() {
    if (!can('server.view')) return;
    try {
      state.server = await api('/server');
      state.serverFailed = false;
      state.serverAlert = { warning: state.server.master.warning, caution: state.server.master.caution };
      renderTabs();
    } catch (err) {
      if (err.status === 401) return showLogin('email', err.code === 'no_access' ? ERRORS.no_access : '');
      state.serverFailed = true;
    }
    if (state.tab === 'server') renderServer();
  }

  function startServerPolling() {
    stopServerPolling();
    loadServer();
    state.serverTimer = setInterval(() => { if (!document.hidden && state.tab === 'server') loadServer(); }, SERVER_REFRESH_MS);
  }

  function stopServerPolling() {
    clearInterval(state.serverTimer);
    state.serverTimer = null;
  }

  async function saveServerSettings(form) {
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const data = await api('/server/settings', {
        body: { trafficLimitGb: Number(form.elements.limit.value), trafficBasis: form.elements.basis.value }
      });
      if (state.server) state.server.settings = data.settings;
      state.serverStatus = { kind: 'ok', text: t('srv.s.saved') };
    } catch (err) {
      state.serverStatus = { kind: 'error', text: ERRORS[err.code] || t('md.saveFailed') };
    }
    document.activeElement?.blur();
    $('#srv-settings-box').innerHTML = window.STAFF_COCKPIT.settings(state.server, state.serverStatus, cockpitHelpers());
    loadServer();
  }

  /* --------------------------------------------------------- Данные парка */

  const cars = () => state.fleet?.cars || [];
  const carName = (car) => car.model || car.wsModel || '—';
  // У гостя «аренда», «бронь» и «ремонт» — одно слово «Занята»
  const statusName = (status) => (status === 'busy' ? t('status.busy') : STATUS[status]);
  const priceOf = (car) => state.fleet?.prices?.[car.model] || null;
  const tariffOf = (car) => state.fleet?.tariffs?.[car.id] || null;
  const seasonName = (name) => (I18N.en[`season.${name}`] ? t(`season.${name}`) : name);
  const tierLabels = () => ['1–2', '3–6', '7–13', '14–27', '28+'].map((range) => `${range} ${t('unit.d')}`);

  function filteredCars() {
    const q = state.filters.q.trim().toLowerCase();
    return cars().filter((car) => {
      if (state.filters.type !== 'all' && car.type !== state.filters.type) return false;
      if (state.filters.status !== 'all' && car.status !== state.filters.status) return false;
      if (!parkOwners.match(car)) return false;
      if (!q) return true;
      return [car.plate, car.model, car.wsModel, car.renter?.name, car.renter?.phone, ...vehicles.oldPlates(car.vehicleId)].some((v) => String(v || '').toLowerCase().includes(q))
        || String(car.plate).replace(/\D/g, '').includes(q.replace(/\D/g, '') || '\u0000');
    });
  }

  function statusPill(status) {
    return `<span class="pill pill--${status}"><span class="dot dot--${status}"></span>${STATUS[status]}</span>`;
  }

  function freeText(car) {
    if (car.status === 'free') return esc(t(car.freeWeek ? 'free.nowWeek' : 'free.now'));
    if (car.freeFrom === 'later') return esc(t('free.later'));
    return esc(t('free.from', { date: '\u0001', rel: '\u0002' }))
      .replace('\u0001', `<b>${esc(dateTime(car.freeFrom))}</b>`).replace('\u0002', esc(relative(car.freeFrom)));
  }

  /* -------------------------------------------------------------- Overview */

  // Категории проблем — у каждой свой ответственный; порядок — порядок в списке
  const CATEGORIES = ['sales', 'service', 'marketing', 'it'];
  const CATEGORY_ICON = { sales: '💼', it: '🖥', marketing: '🌐', service: '🔧' };
  const PER_CATEGORY = 3;

  /** Проблемы самого портала: нет связи с сервером или список проблем не обновился */
  function clientProblems() {
    if (state.offline) {
      return [{ category: 'it', level: 'error', title: t('it.offline'), detail: t('it.offlineDetail', { time: state.fleet?.updatedAt ? dateTime(state.fleet.updatedAt) : '—' }) }];
    }
    if (state.dashboardFailed) return [{ category: 'it', level: 'warning', title: t('it.dashFailed'), detail: t('it.dashFailedDetail') }];
    return [];
  }

  /** Строка проблемы: ● ошибка / ▲ предупреждение; по нажатию — туда, где её исправляют */
  function problemItem(p) {
    const level = p.quiet ? '<span class="problem__level problem__level--wait" aria-hidden="true">🔄</span>' : p.level === 'error'
      ? `<span class="problem__level problem__level--error">● ${esc(t('ov.error'))}</span>`
      : `<span class="problem__level problem__level--warning">▲ ${esc(t('ov.warning'))}</span>`;
    const body = `${level}<span class="problem__main"><span class="problem__title">${esc(p.title)}</span><span class="problem__detail">${esc(p.detail || '')}</span></span>`;
    const item = p.target && tabs().some((x) => x.id === p.target.tab)
      ? `<button type="button" class="problem" data-problem="${esc(p.target.tab)}" data-q="${esc(p.target.q || '')}"${p.target.deal ? ` data-deal="${Number(p.target.deal)}"` : ''}${p.target.doc ? ` data-doc="${Number(p.target.doc)}"` : ''}${p.target.job ? ` data-job="${Number(p.target.job)}"` : ''}>${body}<span class="problem__go" aria-hidden="true">›</span></button>`
      : `<div class="problem">${body}</div>`;
    return item + pickLine(p) + analystLine(p);
  }

  /**
   * Бронь из группы без госномера (решение владельца 22.12): выбрать машину — свободные на даты брони этой модели
   * кнопками, любая другая — по госномеру. Номер дописывается в отчёт группы
   */
  function pickLine(p) {
    const k = p.pick;
    if (!k?.msg || !(can('op_booking.edit') || ['owner', 'admin'].includes(state.user?.role))) return '';
    const id = esc(String(k.msg));
    const chips = (k.free || []).map((plate) => `<button type="button" class="btn btn--small" data-noplate="${id}" data-plate="${esc(plate)}">🚗 #${esc(plate)}</button>`).join('');
    return `<div class="problem__pick"><span class="problem__pick-h">${esc(t('ov.pickCar'))}:</span>${chips}
      <span class="problem__pick-own"><input type="text" inputmode="numeric" maxlength="8" placeholder="#1234" data-noplate-in="${id}" aria-label="${esc(t('ov.pickOther'))}">
      <button type="button" class="btn btn--small btn--primary" data-noplate="${id}">${esc(t('ov.pickOk'))}</button></span></div>`;
  }
  async function pickPlate(msg, plate) {
    const value = String(plate || '').replace(/[^\d]/g, '');
    if (!value) { window.alert(t('ov.pickEmpty')); return; }
    try {
      await api('/bookings/noplate', { body: { msg, plate: value } });
    } catch (err) {
      window.alert(t(['busy', 'unknown_plate', 'has_plate'].includes(err.code) ? `ov.pickErr.${err.code}` : 'ov.pickErr.other'));
      return;
    }
    await loadData();
  }

  /**
   * Строка Аналитика под предупреждением (решение 13.12): что он о нём думает и что делает.
   * Владелец и админ — с кнопками (вопрос окном, «Отменить», вкладка), остальные — только текст.
   */
  function analystLine(p) {
    const a = p.an;
    if (!a?.text) return '';
    const boss = ['owner', 'admin'].includes(state.user?.role);
    const pa = `data-an-title="${esc(p.title || '')}" data-an-detail="${esc(p.detail || '')}"`;
    // «Исправил сам» и «в плане» — окно решения: что поменял, почему, по какому вопросу (решение 13.12)
    const why = a.action ? `<button type="button" class="btn btn--small" data-an-openact="${Number(a.action)}" ${pa}>🔎 ${esc(t('ov.anWhy'))}</button>` : '';
    // Вопрос по догадке в группе (решение 22.12) — тоже окно догадки: вопрос, варианты, ответы
    const btn = !boss ? ''
      : (a.state === 'waiting' || a.state === 'asked' || a.state === 'needs') && a.hyp ? `<button type="button" class="btn btn--small${a.state === 'waiting' ? ' btn--primary' : ''}" data-an-open="${Number(a.hyp)}" ${pa}>🔎 ${esc(t('ov.anOpen'))}</button>`
        : a.state === 'fixed' && a.action ? `${why}<button type="button" class="btn btn--small" data-an-ovundo="${Number(a.action)}">↩ ${esc(t('an.undo'))}</button>`
          : a.state === 'planned' ? why
            : a.state === 'asked' ? `<button type="button" class="btn btn--small" data-an-ovtab="work">🔎 ${esc(t('ov.anTab'))}</button>` : '';
    // Одна причина — одна строка (решение 22.12): другие предупреждения с той же причиной — списком под ней
    const same = (p.same || []).length ? `<div class="problem__same muted jr-small">↳ ${esc(t('ov.anSame'))}: ${p.same.map((x) => esc(x.title)).join(' · ')}</div>` : '';
    return `<div class="problem__an is-${esc(a.state || 'needs')}"><span class="problem__an-text"><b>🔎 ${esc(t('ov.an'))}:</b> ${esc(a.text)}</span>${btn}</div>${same}`;
  }
  /**
   * Карточка техники (решение 17.12): предупреждения «Обзора» по этой машине и под каждым — строка Аналитика,
   * как в «Обзоре» (владелец и админ — с кнопками, остальные — только текст)
   */
  function carAnalyst(car) {
    const src = state.dashboard?.problems || warn.data?.problems || [];
    const list = src.filter((p) => p.target?.tab === 'fleet' && p.target.q && p.target.q === car.plate && p.an?.text);
    if (!list.length) return '';
    return `<div class="vh-an">${list.map((p) => `<div class="vh-an__row"><div class="vh-an__warn">${p.quiet ? '🔄' : p.level === 'error' ? '⛔' : '⚠️'} ${esc(p.title)}${p.detail ? ` <span class="muted">· ${esc(p.detail)}</span>` : ''}</div>${analystLine(p)}</div>`).join('')}</div>`;
  }
  /** «↩ Отменить» под предупреждением: то, что Аналитик исправил сам */
  async function analystUndo(id) {
    if (!window.confirm(t('ov.anUndoAsk'))) return;
    try {
      await api('/analyst/undo', { body: { id } });
    } catch {
      window.alert(t('an.err.other'));
      return;
    }
    await loadData();
  }

  /**
   * Перейти к проблеме: машина в «Парке», заявки, модель в «Прайсе», «Журнал»; deal — сразу карточка брони
   * («Какой агент?»); doc — договор («Вне прайса»); «Финансы» с q — к своему разделу (disc — «Скидки»)
   */
  function goProblem(tab, q, deal, doc, job) {
    if (deal) return deals.open(Number(deal));
    // Заявка механику (заказ запчастей): вкладка «Сервис» и сама заявка
    if (job && tab === 'service') { setTab('service'); return service.openCard(Number(job)); }
    if (doc) return openContract(Number(doc));
    if (tab === 'finance') {
      setTab('finance');
      // Раздел появится, когда «Финансы» загрузятся
      if (q) {
        const until = Date.now() + 8000;
        const find = () => {
          const el = document.getElementById(`fin-${q}`);
          if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          else if (Date.now() < until) setTimeout(find, 250);
        };
        setTimeout(find, 100);
      }
      return undefined;
    }
    if (tab === 'journal') {
      setTab('journal');
      return journal.show({ plate: q || '' });
    }
    if (tab === 'price') {
      price.show({ q: q || '' });
      return setTab('price');
    }
    state.filters = { q: q || '', type: 'all', status: 'all', investor: 'all' };
    if (tab === 'requests') state.reqFilter = 'new';
    return setTab(tab);
  }

  /**
   * Окно «Проблемы»: счётчики по категориям (продажи, IT, сайт, сервис) и всего,
   * по нажатию на категорию — только она; в каждой сначала ошибки,
   * по нажатию на проблему — нужная машина, заявка или модель
   */
  /**
   * Владельцу и админу — строка «🔎 Аналитик: исправил сам за сутки N · ждут вашего ответа M» (решение 13.12):
   * нажатие ведёт во вкладку «Аналитик» к этим карточкам
   */
  function analystStrip() {
    const a = state.dashboard?.analyst;
    if (!a || !['owner', 'admin'].includes(state.user?.role)) return '';
    return `<div class="ov-an">
      <span>🔎 <b>${esc(t('ov.an'))}:</b></span>
      <button type="button" class="ov-an__b" data-an-ovtab="self">✅ ${esc(t('ov.anFixed', { n: a.fixed24h }))}</button>
      <button type="button" class="ov-an__b${a.waiting ? ' is-hot' : ''}" data-an-ovtab="wait">❓ ${esc(t('ov.anWaiting', { n: a.waiting }))}</button>
      ${a.uncertainty ? `<button type="button" class="ov-an__b${a.uncertainty.thb ? ' is-hot' : ''}" data-an-ovtab="unc">🎯 ${esc(t('ov.anUnc', { sum: Math.round(a.uncertainty.thb) ? money(Math.round(a.uncertainty.thb)) : '0 ฿' }))}</button>` : ''}
      ${a.score ? `<span class="ov-an__score">📊 ${esc(t('ov.anScore', a.score))}${a.score.noAnswer ? ` · <b>${esc(t('ov.anNoAnswer', { n: a.score.noAnswer }))}</b>` : ''}</span>` : ''}
    </div>`;
  }

  function renderProblems() {
    if (!state.dashboard && !state.offline && !state.dashboardFailed) return '';
    return analystStrip() + problemsBlock();
  }
  function problemsBlock() {
    const everything = [...clientProblems(), ...(state.dashboard?.problems || [])];
    // «🔄 Ждём Автопрокат»: портал проверен, Автопрокат ещё не исправили — не ошибка, свёрнутым блоком внизу
    const waiting = everything.filter((p) => p.quiet);
    const problems = everything.filter((p) => !p.quiet);
    const waitBlock = waiting.length ? `
      <details class="card wswait">
        <summary><b>${esc(t('ov.wsWait', { n: waiting.length }))}</b> <span class="muted jr-small">${esc(t('ov.wsWaitNote'))}</span></summary>
        ${waiting.map(problemItem).join('')}
      </details>` : '';
    if (!problems.length) return `<div class="ok-line">${esc(t('ov.noProblems'))}</div>${waitBlock}`;
    const errors = problems.filter((p) => p.level === 'error').length;
    const byCategory = CATEGORIES.map((c) => [c, problems.filter((p) => (p.category || 'it') === c)]);
    const filter = state.problemCat;
    const chips = [['all', problems.length], ...byCategory.map(([c, list]) => [c, list.length])].map(([id, n]) => `
      <button type="button" class="pchip" data-pcat="${id}" aria-pressed="${filter === id}"${n || id === 'all' ? '' : ' disabled'}>${id === 'all' ? '' : `${CATEGORY_ICON[id]} `}${esc(id === 'all' ? t('ov.allCats') : t(`catShort.${id}`))} <b>${n}</b></button>`).join('');
    const item = problemItem;
    const sections = byCategory.filter(([c, list]) => list.length && (filter === 'all' || filter === c)).map(([c, list]) => {
      const open = filter === c || state.openCats.has(c);
      return `
        <div class="pcat" data-category="${c}">
          <h3 class="pcat__title">${CATEGORY_ICON[c]} ${esc(t(`cat.${c}`))} · ${list.length}</h3>
          <p class="pcat__who muted jr-small">${esc(t(`cat.who.${c}`))}</p>
          ${(open ? list : list.slice(0, PER_CATEGORY)).map(item).join('')}
          ${list.length > PER_CATEGORY && filter !== c ? `<button type="button" class="link pcat__more" data-pmore="${c}">${esc(open ? t('ov.showLess') : t('ov.showAll', { n: list.length }))}</button>` : ''}
        </div>`;
    }).join('');
    return `
      <section class="card problems" aria-labelledby="problems-title">
        <div class="problems__head">
          <h2 id="problems-title">${esc(t('ov.problems', { n: problems.length }))}</h2>
          ${errors ? `<span class="problems__errors">${esc(t('ov.errorsOf', { n: errors }))}</span>` : ''}
        </div>
        <div class="pchips" role="group">${chips}</div>
        ${sections}
      </section>${waitBlock}`;
  }

  /** Загрузка парка на 14 дней: доля техники в аренде и в брони по дням */
  function renderLoadChart(load) {
    if (!load?.length) return '';
    const totals = load.map((d) => d.rent + d.reserve);
    const peak = totals.indexOf(Math.max(...totals));
    const cols = load.map((d, i) => {
      const day = new Date(`${d.date}T00:00:00Z`);
      const total = totals[i];
      const label = (i === 0 || i === peak) && total ? `<span class="load__value">${total}%</span>` : '';
      const segments = [['rent', d.rent], ['reserve', d.reserve]].filter(([, v]) => v > 0)
        // Высота столбика — доля парка, внутри него части делятся пропорционально
        .map(([kind, v]) => `<span class="load__seg load__seg--${kind}" style="flex-grow:${v}"></span>`).join('');
      const align = i < 3 ? ' load__tip--left' : i > load.length - 4 ? ' load__tip--right' : '';
      return `
        <div class="load__col" tabindex="0" aria-label="${esc(t('ov.colAria', { day: `${fmtWeekday.format(day)} ${shortDate(d.date)}`, r: d.rent, b: d.reserve }))}">
          <div class="load__area">${label}<div class="load__stack" style="height:${Math.min(100, total)}%">${segments}</div></div>
          <span class="load__x${i === 0 ? ' load__x--today' : ''}"><b>${day.getUTCDate()}</b><span class="load__wd">${esc(fmtWeekday.format(day).slice(0, 2))}</span></span>
          <span class="load__tip${align}" role="tooltip"><b>${esc(`${fmtWeekday.format(day)} ${shortDate(d.date)}`)}</b>
            <span><i class="sw sw--rent"></i>${esc(STATUS.rent)} ${d.rent}%</span><span><i class="sw sw--reserve"></i>${esc(STATUS.reserve)} ${d.reserve}%</span>
            <span class="muted">${esc(t('ov.inService', { s: d.service, f: Math.max(0, 100 - d.rent - d.reserve - d.service) }))}</span></span>
        </div>`;
    }).join('');
    const rows = load.map((d) => `<tr><td>${esc(`${fmtWeekday.format(new Date(`${d.date}T00:00:00Z`))} ${shortDate(d.date)}`)}</td><td>${d.rent}%</td><td>${d.reserve}%</td><td>${d.service}%</td></tr>`).join('');
    return `
      <div class="card load">
        <div class="load__head">
          <b>${esc(t('ov.loadTitle'))}</b>
          <span class="load__legend"><span><i class="sw sw--rent"></i>${esc(STATUS.rent)}</span><span><i class="sw sw--reserve"></i>${esc(STATUS.reserve)}</span></span>
        </div>
        <div class="load__plot">
          <div class="load__grid" aria-hidden="true"><span style="bottom:100%">100%</span><span style="bottom:50%">50%</span><span style="bottom:0">0</span></div>
          <div class="load__cols">${cols}</div>
        </div>
        <details class="load__table">
          <summary>${esc(t('ov.asTable'))}</summary>
          <div class="table-wrap"><table class="type-table"><thead><tr><th>${esc(t('ov.day'))}</th><th>${esc(STATUS.rent)}</th><th>${esc(STATUS.reserve)}</th><th>${esc(STATUS.service)}</th></tr></thead><tbody>${rows}</tbody></table></div>
        </details>
      </div>`;
  }

  const SOURCE_ICON = { get telegram() { return window.ChLogo.tg(16); }, site: '🌐', get whatsapp() { return window.ChLogo.wa(16); }, instagram: '📷', facebook: '👍' };

  /**
   * Заявки: новые (не взяты в работу), взятые сегодня, всего за сегодня;
   * источники — подключённые и ещё не подключённые каналы; список новых
   */
  function renderRequestsBlock(fresh) {
    const stats = state.dashboard?.requests;
    const list = fresh.length ? `
      <h3 class="subsection-title">${esc(t('ov.waitingList'))}</h3>
      <div class="card">
        ${fresh.slice(0, 5).map((r) => `
          <div class="row" data-goto="requests">
            <div class="row__main">
              <div class="row__title">#${r.id} · ${esc(r.model || TYPE_ONE[r.vehicleType] || t('ov.question'))}</div>
              <div class="row__sub">${esc(r.clientName || '')} · ${SOURCE_ICON[r.channel] || ''} ${esc(CHANNELS[r.channel] || r.channel)}</div>
            </div>
            <div class="row__side">${r.dateFrom ? `${esc(shortDate(r.dateFrom))} – ${esc(shortDate(r.dateTo))}` : ''}</div>
          </div>`).join('')}
      </div>` : '';
    if (!stats) return `<h2 class="section-title">${esc(t('req.section'))}</h2>${list || `<p class="muted note">${esc(t('ov.noNew'))}</p>`}`;
    const offline = stats.sources.filter((s) => !s.connected);
    return `
      <h2 class="section-title">${esc(t('req.section'))}</h2>
      <div class="stats stats--3">
        <div class="stat${stats.waiting ? ' stat--alert' : ''}" data-goto="requests"><div class="stat__value">${stats.waiting}</div><div class="stat__label"><span class="dot dot--rent"></span>${esc(t('req.waiting'))}</div></div>
        <div class="stat"><div class="stat__value">${stats.takenToday}</div><div class="stat__label"><span class="dot dot--free"></span>${esc(t('req.takenToday'))}</div></div>
        <div class="stat"><div class="stat__value">${stats.today}</div><div class="stat__label">${esc(t('req.today'))}</div></div>
      </div>
      <div class="card sources">
        <div class="sources__row sources__row--head"><span>${esc(t('src.title'))}</span><span>${esc(t('src.today'))}</span><span>${esc(t('src.days30'))}</span></div>
        ${stats.sources.map((s) => `
          <div class="sources__row${s.connected ? '' : ' is-off'}">
            <span class="sources__name">${SOURCE_ICON[s.id]} ${esc(t(`src.${s.id}`))}<small class="sources__state${s.error ? ' sources__state--error' : ''}">${s.error ? '🔴 ' : s.connected ? '🟢 ' : ''}${esc(t(s.error ? 'src.error' : s.connected ? 'src.connected' : 'src.off'))}</small></span>
            <span>${s.connected ? s.today : '—'}</span>
            <span>${s.connected ? s.days30 : '—'}</span>
          </div>`).join('')}
        ${offline.length ? `<p class="sources__hint">${esc(t('src.offHint'))}</p>` : ''}
      </div>
      ${list}`;
  }

  function renderOverview() {
    if (!state.fleet) return loadingBox();
    const all = cars();
    if (!all.length) return `${factoryPreview()}${renderProblems()}<div class="empty">${esc(t(state.fleet.enabled ? 'ov.noWsData' : 'ov.wsOff'))}</div>`;

    const count = (status, type) => all.filter((c) => (!status || c.status === status) && (!type || c.type === type)).length;
    // «Сейчас»: свободна, в аренде, в сервисе. Брони — отдельным блоком ниже
    const stats = ['free', 'rent', 'service'].map((s) => `
      <div class="stat">
        <div class="stat__value">${count(s)}</div>
        <div class="stat__label"><span class="dot dot--${s}"></span>${esc(STATUS[s])}</div>
      </div>`).join('');

    const weekAhead = Date.now() + 7 * DAY_MS;
    const bookedSoon = (type) => all.filter((c) => c.type === type
      && c.segments.some((seg) => seg.kind === 'reserve' && Date.parse(seg.to) > Date.now() && Date.parse(seg.from) <= weekAhead)).length;
    // На компьютере — таблица, на телефоне — название и «всего» строкой, под ними 4 числа с подписями
    const typeCols = [['free', STATUS.free, (type) => count('free', type)], ['rent', STATUS.rent, (type) => count('rent', type)],
      ['service', STATUS.service, (type) => count('service', type)], ['reserve', t('ov.booked7'), bookedSoon]];
    const typeRows = Object.keys(TYPES).map((type) => `
      <div class="types__row">
        <span class="types__name">${esc(TYPES[type])}</span>
        ${typeCols.map(([kind, label, value]) => `<span class="types__cell"><b>${value(type)}</b><small><i class="dot dot--${kind}"></i>${esc(label)}</small></span>`).join('')}
        <span class="types__total"><b>${count(null, type)}</b><small>${esc(t('ov.all'))}</small></span>
      </div>`).join('');

    const outlook = state.dashboard?.outlook;
    const ahead = outlook ? `
      <h2 class="section-title">${esc(t('ov.bookingsAhead'))}</h2>
      <div class="stats stats--3">
        <div class="stat"><div class="stat__value">${outlook.next7.bookings}</div><div class="stat__label"><span class="dot dot--reserve"></span>${esc(t('ov.next7', { vehicles: tn('n.vehicles', outlook.next7.vehicles) }))}</div></div>
        <div class="stat"><div class="stat__value">${outlook.next30.bookings}</div><div class="stat__label"><span class="dot dot--reserve"></span>${esc(t('ov.next30', { vehicles: tn('n.vehicles', outlook.next30.vehicles) }))}</div></div>
        <div class="stat"><div class="stat__value">${outlook.bookedDays30}</div><div class="stat__label">${esc(t('ov.bookedDays'))}</div></div>
      </div>
      ${outlook.waitingNow ? `<p class="muted note">${esc(t('ov.waiting', { vehicles: tn('n.bookedVehicles', outlook.waitingNow) }))}</p>` : ''}
      ${renderLoadChart(outlook.load)}` : '';

    const now = Date.now();
    const soon = now + 48 * 3600000;
    const freeing = all
      .filter((c) => c.status !== 'free' && c.freeFrom && c.freeFrom !== 'later' && Date.parse(c.freeFrom) <= soon)
      .sort((a, b) => Date.parse(a.freeFrom) - Date.parse(b.freeFrom));
    const pickups = all
      .flatMap((c) => c.segments.filter((s) => s.kind === 'reserve' && Date.parse(s.from) > now && Date.parse(s.from) <= soon).map((s) => ({ car: c, seg: s })))
      .sort((a, b) => Date.parse(a.seg.from) - Date.parse(b.seg.from));
    const fresh = state.requests.filter((r) => r.status === 'new' && !r.archived);

    const carRow = (car, side) => `
      <div class="row">
        <div class="row__main">
          <div class="row__title">${esc(carName(car))}</div>
          <div class="row__sub"><span class="car__plate">${esc(car.plate)}</span>${statusPill(car.status)}</div>
        </div>
        <div class="row__side">${side}</div>
      </div>`;

    return `
      ${factoryPreview()}
      ${renderProblems()}
      ${renderRequestsBlock(fresh)}
      <h2 class="section-title">${esc(t('ov.rightNow', { vehicles: tn('n.vehicles', all.length) }))}</h2>
      <div class="stats stats--3">${stats}</div>
      ${ahead}

      <h2 class="section-title">${esc(t('ov.byType'))}</h2>
      <div class="card types">
        <div class="types__row types__row--head" aria-hidden="true"><span></span>${typeCols.map(([, label]) => `<span>${esc(label)}</span>`).join('')}<span>${esc(t('ov.all'))}</span></div>
        ${typeRows}
      </div>

      <h2 class="section-title">${esc(t('ov.returning'))}</h2>
      <div class="card">
        ${freeing.length ? freeing.map((c) => carRow(c, `${esc(dateTime(c.freeFrom))}<br><span class="muted">${esc(relative(c.freeFrom))}</span>`)).join('') : `<div class="empty">${esc(t('ov.noReturning'))}</div>`}
      </div>

      <h2 class="section-title">${esc(t('ov.pickups'))}</h2>
      <div class="card">
        ${pickups.length ? pickups.map(({ car, seg }) => carRow(car, `${esc(dateTime(seg.from))}<br><span class="muted">${esc(relative(seg.from))}</span>`)).join('') : `<div class="empty">${esc(t('ov.noPickups'))}</div>`}
      </div>`;
  }

  /* ----------------------------------------------------------------- Fleet */

  function renderFilters({ withStatus }) {
    const f = state.filters;
    const typeChips = [['all', t('filter.allTypes')], ...Object.entries(TYPES)].map(([id, label]) =>
      `<button type="button" class="chip" data-filter="type" data-value="${id}" aria-pressed="${f.type === id}">${esc(label)}</button>`).join('');
    const statusChips = withStatus ? [['all', t('filter.anyStatus')], ...(isGuest() ? ['free', 'busy'] : Object.keys(STATUS)).map((id) => [id, statusName(id)])].map(([id, label]) =>
      `<button type="button" class="chip" data-filter="status" data-value="${id}" aria-pressed="${f.status === id}">${id !== 'all' ? `<span class="dot dot--${id}"></span>` : ''}${esc(label)}</button>`).join('') : '';
    return `
      <div class="toolbar">
        <input class="search" type="search" placeholder="${esc(t(isGuest() ? 'gs.search' : 'fleet.search'))}" value="${esc(f.q)}" data-search autocomplete="off" />
        <div class="chips">${typeChips}</div>
        ${withStatus ? `<div class="chips">${statusChips}</div>` : ''}
        ${parkOwners.html()}
      </div>`;
  }

  function renderFleet() {
    if (!state.fleet) return loadingBox();
    // Гость: фото, модель, номер, год, свободна или занята и до какого числа — без кнопок и подробностей
    if (isGuest()) {
      const shown = filteredCars();
      return `
        ${renderFilters({ withStatus: true })}
        <div class="result-count">${esc(t('fleet.count', { n: shown.length, total: cars().length }))}</div>
        <div class="list gs-list">${shown.length ? shown.map((car) => guest.renderCar(car, tariffOf(car))).join('') : nothingFound()}</div>`;
    }
    // «Только с проблемами» — кнопкой над списком
    const list = vehicles.filterProblems(filteredCars());
    return `
      ${vehicles.toolbar(cars())}
      ${renderFilters({ withStatus: true })}
      <div class="result-count">${esc(t('fleet.count', { n: list.length, total: cars().length }))}</div>
      ${deals.searchHits(state.filters.q)}
      ${vehicles.view() === 'table'
        ? (list.length ? vehicles.renderTable(list) : nothingFound())
        : `<div class="list" style="margin-top:10px">${list.length ? list.map(renderCar).join('') : nothingFound()}</div>`}
      ${vehicles.renderArchive()}`;
  }

  /* ------------------------- Карточки техники в портале: правка и архив (vehicles.js) */

  const bkkToday = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  const vehicleReport = window.STAFF_INVESTOR.report({ api, esc, lang: () => lang, openDeal: (id) => deals.open(Number(id)) });
  const vehicles = window.STAFF_VEHICLES.create({
    // «📊 Отчёт по машине» (investor.js)
    openReport: (plate) => vehicleReport.open(plate, state.fleet?.cars?.find((c) => c.plate === plate)?.model || ''),
    api, t, esc, money, dateTime, pick,
    inventoryButton: () => inventory.button(),
    // «💎 Рыночная оценка» в карточке — только владельцу и админу
    isBoss: () => ['owner', 'admin'].includes(state.user?.role),
    // Статус «Бронь» в «Парке» — форма брони с суммой и предоплатой
    canBook: () => mayOp('booking'),
    // Бронь только в Автопрокате — «📷 По скриншоту» (перенос в портал)
    wsiButton: (plate, from) => wsi.button(plate, from),
    // «Внести продление» (в Автопрокате продлили) — «＋ Операция → Продление» с техникой и новой датой
    canExtend: () => mayOp('extend'),
    openExtend: (vehicleId, newTo) => op.openKind('extend', { vehicleId, form: { newTo } }),
    // «Сменить статус» (Б1): возврат и выдача — полной формой, а не коротким окном
    canReturn: () => mayOp('return'),
    openReturn: (vehicleId, contractId) => op.openKind('return', { vehicleId, contractId: contractId || 0 }),
    canIssue: () => mayOp('issue'),
    // История оплат по технике в карточке — финансам и тем, кто меняет «Парк»
    canPayments: () => can('finance.view') || can('fleet.edit'),
    openBooking: (prefill) => op.openBooking(prefill),
    shortDate: (iso) => shortDate(iso),
    today: bkkToday,
    fleet: () => state.fleet,
    // ⚠ в строке техники — ошибки моих отделов по этой машине
    alertsFor: (plate) => fleetAlerts()[plate] || 0,
    catalogModels: () => Object.keys(state.fleet?.prices || {}),
    statusName: (status) => STATUS[status] || status,
    canSetStatus: () => Boolean(state.fleet?.canSetStatus),
    // Фото и описание модели для сайта — бывшая вкладка «Сайт», теперь из карточки техники
    canEditModel: () => can('site.edit'),
    openModel: async (model) => {
      if (!(state.models || []).some((m) => m.model === model)) await loadModels();
      openModel(model);
      $('#model-dialog').addEventListener('close', () => { if (state.tab === 'fleet') loadData(); }, { once: true });
    },
    rerender: () => render(),
    openInvestor: (id) => openInvestor(id),
    reload: async () => { await loadData(); render(); },
    statusFilter: () => state.filters.status,
    canDocs: () => can('docs.view') || can('docs.edit'),
    canDocsEdit: () => can('docs.edit'),
    canCrm: () => can('crm.view'),
    openContract: (id) => openContract(id),
    newContract: (prefill) => newContract(prefill),
    openClient: (id) => openClient(id),
    // 🛒 Заказ запчастей — окно «Сервиса» поверх «Парка» (вкладку не меняем)
    canParts: () => can('service.view') || can('service.edit'),
    openParts: (vehicleId) => service.openParts(vehicleId),
    openPartsCard: (id) => service.openCard(id)
  });

  /* ------------------------- Переходы между «Парком», CRM и «Документами» */

  function openContract(id) {
    setTab('docs');
    docs.openContract(id);
  }

  /* Календарь: нажатие на пустую клетку — новая бронь или выдача этой техники на этот день */

  function closeCalMenu() { document.querySelector('.cal-pop')?.remove(); }
  const dmy = (day) => `${day.slice(8, 10)}.${day.slice(5, 7)}`;

  // Сейчас по Таиланду, ЧЧ:ММ (кратно 5 минутам) — время выдачи «сейчас»
  function bangkokHm() {
    const d = new Date(Math.round(Date.now() / 300000) * 300000 + TZ_OFFSET_MS);
    return d.toISOString().slice(11, 16);
  }

  function calNewMenu(track, event) {
    closeCalMenu();
    const cal = track.closest('.cal');
    const dayW = Number(cal?.dataset.dayW) || 0;
    const start = Number(cal?.dataset.calStart) || 0;
    if (!dayW || !start) return;
    const idx = Math.floor((event.clientX - track.getBoundingClientRect().left) / dayW);
    const dayMs = start + idx * DAY_MS;
    const today = bangkokDayStart();
    if (idx < 0 || dayMs < today) return;
    const [vehicleId, plate, status] = track.dataset.calEmpty.split('|');
    const day = new Date(dayMs + TZ_OFFSET_MS).toISOString().slice(0, 10);
    const items = [];
    if (mayOp('booking')) items.push(`<button type="button" data-cal-new="booking|${vehicleId}|${day}">🔖 ${esc(t('cal.newBooking', { date: dmy(day) }))}</button>`);
    if (dayMs === today && status === 'free' && mayOp('issue')) items.push(`<button type="button" data-cal-new="issue|${vehicleId}|${day}">🔑 ${esc(t('cal.issueNow'))}</button>`);
    if (!items.length) return;
    const menu = document.createElement('div');
    menu.className = 'cal-pop';
    menu.setAttribute('role', 'menu');
    menu.innerHTML = `<div class="cal-pop__head">${esc(plate)} · ${esc(dmy(day))}</div>${items.join('')}`;
    document.body.appendChild(menu);
    const r = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(event.clientX, window.innerWidth - r.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(event.clientY + 6, window.innerHeight - r.height - 8))}px`;
  }

  // Меню закрывается нажатием мимо него, Esc и прокруткой
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.cal-pop')) closeCalMenu(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCalMenu(); });
  window.addEventListener('scroll', closeCalMenu, true);

  function newContract(prefill = {}) {
    setTab('docs');
    docs.openNew(prefill);
  }

  function openClient(id) {
    setTab('crm');
    crm.open(id);
  }

  /** Карточка техники в «Парке»: только она в списке, раскрыта */
  function openVehicle(plate, { viaGame = false } = {}) {
    state.filters = { q: String(plate || ''), type: 'all', status: 'all', investor: 'all' };
    const car = cars().find((c) => c.plate === plate);
    if (car) state.expanded.add(car.id);
    vehicles.showCards();
    setTab('fleet', viaGame ? { viaGame: true } : undefined);
  }



  function renderCar(car) {
    const price = priceOf(car);
    // Цена на сегодня — из сезонного прайса по госномеру, иначе «от» из каталога
    const tariff = tariffOf(car);
    const todayPrice = tariff?.tiers?.[0];
    const priceText = todayPrice
      ? `${t('fleet.perDayToday', { price: money(todayPrice) })}${tariff.verified ? '' : ' ⚠️'}`
      : price?.perDay ? t('fleet.perDay', { price: money(price.perDay) }) : price?.priceFrom ? t('fleet.fromPerDay', { price: money(price.priceFrom) }) : '';
    const deposit = tariff?.deposit || car.deposit || price?.deposit;
    const seasonText = tariff
      ? `${seasonName(tariff.season)}${tariff.verified ? '' : ` — ⚠️ ${t('fleet.notVerified')}`}${tariff.suspicious ? ` — ⚠️ ${t('fleet.typo')}` : ''}`
      : '';
    const seasonTiers = tariff?.tiers
      ? tariff.tiers.map((v, i) => (v ? `${tierLabels()[i]}: ${money(v)}` : null)).filter(Boolean).join(' · ')
      : '';
    const open = state.expanded.has(car.id);
    const upcoming = car.segments.filter((s) => Date.parse(s.to) > Date.now());
    const tariffs = car.tariffs.length
      ? car.tariffs.map((x) => `${x.min}–${x.max >= 999 ? '∞' : x.max} ${t('unit.d')}: ${money(x.cost)}`).join(' · ')
      : '';
    const tiers = price && (price.perDay || price.perDayWeek || price.perDayMonth)
      ? [price.perDay && `1–6 ${t('unit.d')}: ${money(price.perDay)}`, price.perDayWeek && `7–29 ${t('unit.d')}: ${money(price.perDayWeek)}`, price.perDayMonth && `30+ ${t('unit.d')}: ${money(price.perDayMonth)}`].filter(Boolean).join(' · ')
      : '';

    return `
      <article class="card car" data-car="${car.id}">
        <div class="car__head">
          <div class="row__main">
            <div class="car__title">${esc(carName(car))}</div>
            <div>${vehicles.rowAlert(car)}<span class="car__plate">${esc(car.plate)}</span>${car.vehicleId ? vehicles.wasLine(car.vehicleId) : ''}<span class="muted" style="font-size:13px">${esc(TYPE_ONE[car.type] || '')}</span></div>
          </div>
          <span class="pill pill--${car.status}"><span class="dot dot--${car.status}"></span>${esc(vehicles.statusText(car))}</span>
        </div>
        ${vehicles.wsLine(car)}
        ${vehicles.renterLine(car)}
        ${vehicles.parkingLine(car)}
        ${vehicles.partsLine(car)}
        ${vehicles.investorLine(car)}
        ${vehicles.problemBadges(car)}
        ${carAnalyst(car)}
        <div class="car__meta">
          <span>${freeText(car)}</span>
          ${priceText ? `<span>${esc(t('fleet.price'))} <b>${esc(priceText)}</b></span>` : ''}
          ${deposit ? `<span>${esc(t('fleet.deposit'))} <b>${esc(money(deposit))}</b></span>` : ''}
        </div>
        ${open ? `
          <div class="car__details">
            <dl>
              <dt>${esc(t('fleet.inWs'))}</dt><dd>${car.ws ? esc(`${car.ws.model} · ${STATUS[car.ws.status]}`) : '—'}</dd>
              ${!car.model ? `<dt>${esc(t('fleet.sheet'))}</dt><dd class="warn">${esc(t('fleet.notMatched'))}</dd>` : ''}
              ${seasonText ? `<dt>${esc(t('fleet.seasonToday'))}</dt><dd${tariff.verified && !tariff.suspicious ? '' : ' class="warn"'}>${esc(seasonText)}</dd>` : ''}
              ${seasonTiers ? `<dt>${esc(t('fleet.priceList'))}</dt><dd>${esc(seasonTiers)}${tariff.overKm ? ` · ${esc(t('fleet.overKm', { price: money(tariff.overKm) }))}` : ''}</dd>` : ''}
              ${tariff && !tariff.tiers ? `<dt>${esc(t('fleet.priceList'))}</dt><dd class="warn">${esc(t('fleet.noRow'))}</dd>` : ''}
              ${tariffs ? `<dt>${esc(t('fleet.tariffs'))}</dt><dd>${esc(tariffs)}</dd>` : ''}
              ${tiers ? `<dt>${esc(t('fleet.catalog'))}</dt><dd>${esc(tiers)}</dd>` : ''}
              <dt>${esc(t('fleet.next7'))}</dt><dd>${esc(t(car.freeWeek ? 'fleet.freeWeek' : 'fleet.busyWeek'))}</dd>
            </dl>
            ${tariff?.tiers || vehicles.partsButton(car) ? `<div class="car__btns">${tariff?.tiers ? `<button type="button" class="btn btn--small" data-car-calc="${car.id}">🧮 ${esc(t('pr.calcOpen'))}</button>` : ''}${vehicles.partsButton(car)}</div>` : ''}
            ${car.vehicleId ? deals.section(car) : car.plan ? vehicles.planBlock(car) : `<div><b>${esc(t('fleet.next30'))}</b>
              ${upcoming.length ? `<ul class="seg-list">${upcoming.map((s) => `
                <li><span class="dot dot--${s.kind}"></span>${esc(STATUS[s.kind])}: ${esc(dateTime(s.from))} → ${esc(dateTime(s.to))}</li>`).join('')}</ul>`
                : `<div class="muted">${esc(t('fleet.nothing30'))}</div>`}
            </div>`}
            ${vehicles.valueBlock(car)}
            ${vehicles.paymentsBlock(car)}
            ${vehicles.historyBlock(car)}
            ${vehicles.mediaBlock(car)}
            ${vehicles.cardBlock(car)}
          </div>` : ''}
      </article>`;
  }

  /* -------------------------------------------------------------- Calendar */

  /**
   * Строка дат всегда видна: отдельная полоса закреплена под строкой фильтров (её высота разная
   * на телефоне и компьютере — считаем после отрисовки) и сдвигается вбок вместе с календарём.
   */
  function calendarAfterRender(left = 0) {
    const cal = document.querySelector('#view .cal');
    const headbar = document.querySelector('#view [data-cal-headbar]');
    if (!cal || !headbar) return;
    const bar = document.querySelector('#view .toolbar');
    const top = (parseFloat(bar ? getComputedStyle(bar).top : '') || 60) + (bar ? bar.offsetHeight : 0);
    headbar.style.setProperty('--cal-head-top', `${top}px`);
    // Полоса прокрутки вбок закреплена внизу экрана (на телефоне — над нижними кнопками приложения)
    // и видна всегда; если все дни помещаются, бегунок на всю ширину
    const hs = document.querySelector('#view [data-cal-hs]');
    const tabs = document.querySelector('.tabs--bottom');
    const below = tabs && getComputedStyle(tabs).display !== 'none' ? tabs.offsetHeight : 0;
    cal.parentElement.style.setProperty('--cal-hs-bottom', `${below}px`);
    if (hs) hs.classList.toggle('is-full', cal.scrollWidth - cal.clientWidth <= 1);
    cal.classList.toggle('cal--hs', !!hs);
    if (!cal.calSync) bindCalScroll(cal, headbar, hs);
    if (left) cal.scrollLeft = left;
    cal.calSync();
  }

  /**
   * Прокрутка календаря вбок: строка дат и бегунок внизу экрана идут за календарём; бегунок
   * тянут мышью или пальцем (клик мимо — бегунок встаёт туда), колесо над полосой листает вбок.
   * Кнопки ◀ ▶ (в строке дат и у «Сегодня») гаснут, когда дальше листать некуда.
   */
  function bindCalScroll(cal, headbar, hs) {
    const track = headbar.querySelector('[data-cal-headtrack]');
    const steps = [...document.querySelectorAll('#view [data-cal-step]')];
    const thumb = hs && hs.firstElementChild;
    const PAD = 6; // отступ бегунка от краёв полосы
    const geo = () => {
      const max = cal.scrollWidth - cal.clientWidth;
      const rail = hs ? hs.clientWidth - 2 * PAD : 0;
      return { max, rail, w: max > 0 ? Math.min(rail, Math.max(48, (rail * cal.clientWidth) / cal.scrollWidth)) : rail };
    };
    const sync = () => {
      track.style.transform = `translateX(${-cal.scrollLeft}px)`;
      const { max, rail, w } = geo();
      if (thumb) {
        thumb.style.width = `${w}px`;
        thumb.style.transform = `translateX(${PAD + (max > 0 ? (cal.scrollLeft / max) * (rail - w) : 0)}px)`;
      }
      for (const b of steps) {
        const off = max <= 0 || (b.dataset.calStep === '-1' ? cal.scrollLeft <= 1 : cal.scrollLeft >= max - 1);
        b.classList.toggle('is-off', off);
        if (b.classList.contains('chip')) b.disabled = off;
      }
    };
    cal.addEventListener('scroll', sync, { passive: true });
    cal.calSync = sync;
    if (!hs) return;
    let grab = null; // где держим бегунок: px от его левого края
    const leftFor = (clientX) => {
      const { max, rail, w } = geo();
      const x = clientX - hs.getBoundingClientRect().left - PAD - grab;
      return Math.min(Math.max(x / Math.max(rail - w, 1), 0), 1) * max;
    };
    hs.addEventListener('pointerdown', (event) => {
      if (event.button) return;
      const box = thumb.getBoundingClientRect();
      grab = event.clientX >= box.left && event.clientX <= box.right ? event.clientX - box.left : box.width / 2;
      hs.setPointerCapture(event.pointerId);
      hs.classList.add('is-drag');
      cal.scrollLeft = leftFor(event.clientX);
      event.preventDefault();
    });
    hs.addEventListener('pointermove', (event) => { if (grab !== null) cal.scrollLeft = leftFor(event.clientX); });
    const drop = () => { grab = null; hs.classList.remove('is-drag'); };
    hs.addEventListener('pointerup', drop);
    hs.addEventListener('pointercancel', drop);
    hs.addEventListener('wheel', (event) => {
      const d = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!d) return;
      cal.scrollLeft += event.deltaMode === 1 ? d * 16 : d;
      event.preventDefault();
    }, { passive: false });
  }

  /** Плавно, если человек не просил браузер обходиться без анимации */
  const calBehavior = () => (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
  let calFitTimer = null;
  window.addEventListener('resize', () => {
    if (state.tab !== 'calendar') return;
    clearTimeout(calFitTimer);
    calFitTimer = setTimeout(() => calendarAfterRender(document.querySelector('#view .cal')?.scrollLeft || 0), 100);
  });

  /** «Jan 2027» (коротко — «Jan ’27») для шапки календаря */
  const monthYear = (local, full) => `${fmtMonth.format(local)} ${full ? local.getUTCFullYear() : `’${String(local.getUTCFullYear()).slice(2)}`}`;

  /** День по Бангкоку: мс → 'YYYY-MM-DD' */
  const bkkDay = (ms) => new Date(ms + TZ_OFFSET_MS).toISOString().slice(0, 10);
  // Свои даты — любой период; 20 лет — только защита от опечатки в годе (как на сервере)
  const CAL_MAX_DAYS = 7305;

  /**
   * Откуда брать полосы: окно /fleet (20 дней назад – 30 вперёд) — из него; другие даты — отдельный запрос
   * (/fleet/calendar). null — ещё грузится (или не загрузилось — state.calErr).
   */
  function calSegments(start, end) {
    const wf = Date.parse(state.fleet.windowFrom || '');
    const wt = Date.parse(state.fleet.windowTo || '');
    if (Number.isFinite(wf) && Number.isFinite(wt) && start >= wf && end <= wt) return (car) => car.segments;
    const key = `${bkkDay(start)}|${bkkDay(end - DAY_MS)}`;
    const have = state.calData?.key === key ? state.calData : null;
    if ((!have || have.stale) && state.calLoading !== key && state.calErr?.key !== key) loadCalRange(key);
    return have ? (car) => have.cars.get(car.plate) || [] : null;
  }

  function loadCalRange(key) {
    const [from, to] = key.split('|');
    state.calLoading = key;
    api(`/fleet/calendar?from=${from}&to=${to}`)
      .then((d) => {
        if (state.calLoading !== key) return;
        state.calData = { key, cars: new Map((d.cars || []).map((c) => [c.plate, c.segments || []])) };
        state.calErr = null;
      })
      .catch((err) => { if (state.calLoading === key) state.calErr = { key, code: err.code || 'error' }; })
      .finally(() => {
        if (state.calLoading !== key) return;
        state.calLoading = null;
        if (state.tab === 'calendar') render({ background: true });
      });
  }

  /** Полоса кнопок календаря: ◀ Сегодня ▶ (◀ ▶ — на неделю, как в строке дат; «Сегодня» — вид по умолчанию), вся история, свои даты */
  /**
   * Окно календаря { start, days }: по умолчанию — с сегодня на полгода, а если есть запись дальше —
   * до неё; «Вся история» — с самой ранней записи; свои даты — как выбрали.
   */
  function calWindow() {
    const today = bangkokDayStart();
    if (state.calDays) {
      const start = state.calStart ? Date.parse(`${state.calStart}T00:00:00+07:00`) : today;
      return { start, days: Math.min(state.calDays, CAL_MAX_DAYS) };
    }
    const lastMs = Date.parse(state.fleet?.calLast || '');
    const firstMs = Date.parse(state.fleet?.calFirst || '');
    const end = Math.max(today + CAL_DEFAULT_DAYS * DAY_MS, Number.isFinite(lastMs) ? bangkokDayStart(lastMs - 1) + DAY_MS : 0);
    const start = Math.max(state.calAll && Number.isFinite(firstMs) ? Math.min(today, bangkokDayStart(firstMs)) : today, end - CAL_MAX_DAYS * DAY_MS);
    return { start, days: Math.round((end - start) / DAY_MS) };
  }

  function calendarControls(start, days) {
    const lastDay = bkkDay(start + (days - 1) * DAY_MS);
    const year = (iso) => (iso.slice(0, 4) !== bkkDay(Date.now()).slice(0, 4) ? ` ${iso.slice(0, 4)}` : '');
    const from = bkkDay(start);
    const custom = state.calCustom ? `
      <div class="cal-custom">
        <label>${esc(t('cal.from'))} <input type="date" data-cal-from value="${esc(from)}"${isGuest() ? ` min="${bkkDay(Date.now())}"` : ''} /></label>
        <label>${esc(t('cal.to'))} <input type="date" data-cal-to value="${esc(lastDay)}"${isGuest() ? ` min="${bkkDay(Date.now())}"` : ''} /></label>
        <button type="button" class="btn btn--small btn--primary" data-cal-apply>${esc(t('cal.show'))}</button>
        ${state.calBad ? `<span class="md-status is-error" role="status">${esc(t('cal.badDates'))}</span>` : ''}
      </div>` : '';
    return `
      <div class="chips cal-nav">
        <button type="button" class="chip" data-cal-step="-1" aria-label="${esc(t('cal.weekBack'))}" title="${esc(t('cal.weekBack'))}" disabled>◀</button>
        <button type="button" class="chip" data-cal-today aria-pressed="${!state.calDays && !state.calAll}">${esc(t('cal.today'))}</button>
        <button type="button" class="chip" data-cal-step="1" aria-label="${esc(t('cal.weekFwd'))}" title="${esc(t('cal.weekFwd'))}" disabled>▶</button>
        <span class="cal-nav__sep"></span>
        ${state.fleet?.calFirst ? `<button type="button" class="chip" data-cal-all aria-pressed="${state.calAll && !state.calDays}">🗂 ${esc(t('cal.all'))}</button>` : ''}
        <button type="button" class="chip" data-cal-custom aria-pressed="${state.calCustom}">📅 ${esc(t('cal.custom'))}</button>
      </div>${custom}
      <p class="cal-shown">${esc(t('cal.shown', { from: shortDate(from) + year(from), to: shortDate(lastDay) + year(lastDay) }))}</p>`;
  }

  function renderCalendar() {
    if (!state.fleet) return loadingBox();
    const { start, days } = calWindow();
    const today = bangkokDayStart();
    const end = start + days * DAY_MS;
    const segsOf = calSegments(start, end);
    // На телефоне — прокрутка вбок, на компьютере — растягиваем на всю ширину
    const minDay = days <= 7 ? 64 : days <= 14 ? 44 : days <= 31 ? 30 : 24;
    const available = ($('#view').clientWidth || 360) - 32 - 130;
    const dayWidth = Math.max(minDay, Math.floor(available / days));
    const width = days * dayWidth;
    const x = (ms) => ((Math.min(Math.max(ms, start), end) - start) / (end - start)) * width;

    const dayCells = Array.from({ length: days }, (_, i) => {
      const dayMs = start + i * DAY_MS;
      const local = new Date(dayMs + TZ_OFFSET_MS);
      const weekday = local.getUTCDay();
      return { i, local, today: dayMs === today, weekend: weekday === 0 || weekday === 6 };
    });
    // Колонки дней (выходные серым) — один слой под всеми строками: на полгода × весь парк не тысячи блоков
    const daysBg = `<div class="cal__cols" style="width:${width}px">${dayCells.map((d) => `<div class="cal__day${d.weekend ? ' cal__day--weekend' : ''}" style="left:${d.i * dayWidth}px;width:${dayWidth}px"></div>`).join('')}</div>`;
    const now = Date.now();
    const nowIn = now >= start && now < end;
    const nowX = x(now);
    // Другие даты — прокрутка к сегодня (если он в окне), иначе к началу
    const calKey = `${start}|${days}`;
    if (state.calShownKey !== calKey) {
      state.calShownKey = calKey;
      state.calJump = nowIn ? Math.max(0, nowX - 2 * dayWidth) : 0;
    }

    // Шапка: «Сегодня» под словом «Техника», по краям строки дат — ◀ ▶ на неделю (прокрутка внутри окна)
    const header = `
      <div class="cal-headbar" data-cal-headbar><div class="cal__row cal__head">
        <div class="cal__label"><span>${esc(t('cal.vehicle'))}</span><button type="button" class="cal-now" data-cal-now>${esc(t('cal.today'))}</button></div>
        <div class="cal-headbar__win">
          <button type="button" class="cal-step cal-step--prev is-off" data-cal-step="-1" aria-label="${esc(t('cal.weekBack'))}" title="${esc(t('cal.weekBack'))}"><span>◀</span></button>
          <button type="button" class="cal-step cal-step--next is-off" data-cal-step="1" aria-label="${esc(t('cal.weekFwd'))}" title="${esc(t('cal.weekFwd'))}"><span>▶</span></button>
          <div class="cal__track" data-cal-headtrack style="width:${width}px">
          ${dayCells.map((d) => `
            <div class="cal__date${d.today ? ' cal__date--today' : ''}" style="left:${d.i * dayWidth}px;width:${dayWidth}px">
              <b>${d.local.getUTCDate()}</b>${days <= 14
                ? `<span>${esc(fmtWeekday.format(d.local))}</span><i>${esc(monthYear(d.local, dayWidth >= 60))}</i>`
                : d.i === 0 || d.local.getUTCDate() === 1 ? `<i class="cal__mstart">${esc(monthYear(d.local, true))}</i>` : '<i></i>'}
            </div>`).join('')}
        </div></div>
      </div></div>`;

    const list = filteredCars();
    const groups = [...Object.keys(TYPES), null].map((type) => ({ type, cars: list.filter((c) => (c.type || null) === type) })).filter((g) => g.cars.length);

    const rows = groups.map((g) => `
      <div class="cal__group" style="width:${width + 128}px"><span>${esc(g.type ? TYPES[g.type] : t('cal.notMatched'))} · ${g.cars.length}</span></div>
      ${g.cars.map((car) => `
        <div class="cal__row">
          <button type="button" class="cal__label" data-cal-car="${esc(car.plate)}" title="${esc(t('cal.openCar'))}"><b>${esc(carName(car))}</b><span class="muted">${esc(car.plate)}${car.parking ? ` · 🅿 ${esc(car.parking.name)}` : ''}</span></button>
          <div class="cal__track"${car.vehicleId ? ` data-cal-empty="${car.vehicleId}|${esc(car.plate)}|${car.status || ''}"` : ''} style="width:${width}px">
            ${(segsOf ? segsOf(car) : []).filter((s) => Date.parse(s.to) > start && Date.parse(s.from) < end)
              // Из Автопроката — только то, чего нет в портале на те же дни (иначе две полосы друг на друге)
              .filter((s, _, all) => !s.ws || !all.some((o) => !o.ws && o.kind === s.kind && Date.parse(o.from) < Date.parse(s.to) && Date.parse(s.from) < Date.parse(o.to)))
              .map((s) => {
              const left = x(Date.parse(s.from));
              const w = Math.max(x(Date.parse(s.to)) - left, 4);
              // Клиент — в подсказке; на компьютере ещё и подписью на полосе (если влезает)
              const who = [s.client?.name, s.client?.phone].filter(Boolean).join(' · ');
              // Из Автопроката: не проверено — пунктиром «нужна проверка»; проверили «Верно: Автопрокат» — обычной полосой
              const seg = car.vehicleId && !s.ws && ['rent', 'reserve', 'service'].includes(s.kind) ? ` data-cal-seg="${car.vehicleId}|${s.kind}|${esc(s.from)}|${esc(s.to)}"` : '';
              return `<div class="bar bar--${s.kind}${s.ws && !s.ok ? ' bar--ws' : ''}" data-cal-car="${esc(car.plate)}"${seg} style="left:${left}px;width:${w}px" title="${esc(`${statusName(s.kind)}: ${dateTime(s.from)} → ${dateTime(s.to)}${who ? ` · ${who}` : ''}${s.ws ? ` · ${t(s.ok ? 'cal.wsChecked' : 'cal.wsOnly')}` : ''}`)}">${who && w >= 46 ? `<span class="bar__who">${esc(s.client.name || s.client.phone)}</span>` : ''}</div>`;
            }).join('')}
            ${nowIn ? `<div class="now-line" style="left:${nowX}px"></div>` : ''}
          </div>
        </div>`).join('')}`).join('');

    const loading = !segsOf ? `<p class="md-status${state.calErr ? ' is-error' : ''}" role="status">${esc(t(state.calErr ? 'cal.loadFailed' : 'cal.loading'))}</p>` : '';

    return `
      ${renderFilters({ withStatus: false })}
      ${calendarControls(start, days)}
      ${loading}
      ${list.length ? `<div class="cal-wrap">${header}
        <div class="cal" data-day-w="${dayWidth}" data-cal-start="${start}" data-now-x="${nowIn ? Math.round(Math.max(0, nowX - 2 * dayWidth)) : -1}"><div class="cal__grid">${daysBg}${rows}</div></div>
        <div class="cal-hs" data-cal-hs aria-hidden="true"><div class="cal-hs__thumb"></div></div>
      </div>` : nothingFound()}
      <div class="legend">
        ${isGuest() ? `<span><i style="background:var(--rent)"></i>${esc(t('status.busy'))}</span>` : `<span><i style="background:var(--rent)"></i>${esc(t('cal.rental'))}</span>
        <span><i style="background:var(--reserve)"></i>${esc(t('cal.booking'))}</span>
        <span><i style="background:transparent;border:2px dashed var(--muted)"></i>${esc(t('cal.wsOnly'))}</span>
        <span><i style="background:repeating-linear-gradient(135deg,var(--service),var(--service) 3px,transparent 3px,transparent 6px);border:1px solid var(--service)"></i>${esc(t('cal.service'))}</span>`}
        <span><i style="background:var(--brand);width:3px"></i>${esc(t('cal.now'))}</span>
      </div>`;
  }

  /* -------------------------------------------------------------- Requests */

  function renderRequests() {
    const archivedCount = state.requests.filter((r) => r.archived).length + (state.tasks || []).filter((x) => x.archived).length;
    // Клиентские и внутренние (от коллег) — вместе; у кого нет доступа к клиентским — только свои внутренние
    const client = can('requests.view') || can('overview.view');
    // Телефон (экран уже 700 точек): только мини-CRM как в «Игре» — плитки этапов и компактные карточки
    // одним списком (решение владельца 10.12: без «Важного» и без большого «Списка»; архив — на компьютере)
    const phone = isNarrow();
    const crmPhone = phone && client;
    const board = !phone && state.reqView === 'board';
    const views = phone
      ? ''
      : ['list', 'board'].map((v) => `<button type="button" class="chip" data-rq-view="${v}" aria-pressed="${state.reqView === v}">${v === 'list' ? '☰' : '▦'} ${esc(t(`rq.${v}`))}</button>`).join('');
    const mine = `<button type="button" class="chip" data-rq-mine aria-pressed="${state.reqMine}">👤 ${esc(t('rq.mine'))}</button>`;
    const filters = board ? '' : ['all', 'new', 'taken', ...(archivedCount ? ['archive'] : [])].map((id) =>
      `<button type="button" class="chip" data-req="${id}" aria-pressed="${state.reqFilter === id}">${esc(t(`req.${id}`))}${id === 'new' && newRequestsCount() ? ` · ${newRequestsCount()}` : id === 'archive' ? ` · ${archivedCount}` : ''}</button>`).join('');
    // Архив — отдельно; в остальных списках (и на доске) заявок из архива нет.
    // Поиск и порядок (по умолчанию — номер, свежие сверху) — одни для списка, доски и телефона
    const list = reqcrm.arrange(state.requests).filter((r) => (!state.reqMine || r.mine) && (state.reqFilter === 'archive' && !board
      ? r.archived
      : !r.archived && (board || state.reqFilter === 'all' || r.status === state.reqFilter)));

    const flash = state.reqFlash ? `<p class="md-status is-ok" role="status">${esc(state.reqFlash)}</p>` : '';
    const type = client ? state.reqType || 'all' : 'internal';
    const types = client ? ['all', 'client', 'internal'].map((x) => `<button type="button" class="chip" data-rq-type="${x}" aria-pressed="${type === x}">${esc(t(`rt.type.${x}`))}</button>`).join('') : '';
    const newTask = `<button type="button" class="btn btn--small btn--primary rt-new" data-rt-new>＋ ${esc(t('rt.new'))}</button>`;
    if (crmPhone) {
      return `<div class="chips rq-bar">${views}${mine}</div>${newTask}${flash}
        ${state.reqMsg ? `<p class="md-status is-error" role="status">${esc(state.reqMsg)}</p>` : ''}
        ${reqcrm.phone(state.requests.filter((r) => !r.archived), (state.tasks || []).filter((x) => !x.archived), { canWork: state.canWorkRequests, mine: state.reqMine })}`;
    }
    const shown = type === 'internal' ? [] : list;
    const archiveView = state.reqFilter === 'archive' && !board;
    const statusOk = (x) => (state.reqFilter === 'new' ? x.stage === 'new' : state.reqFilter === 'taken' ? x.stage === 'work' : true);
    // Внутренние в архиве — только в «Архиве»; в остальных списках и на доске их нет
    const tasks = type === 'client' ? [] : reqcrm.arrange((state.tasks || []).filter((x) => (!state.reqMine || x.mine) && (archiveView ? x.archived : !x.archived && (board || statusOk(x)))), { task: true });
    const tools = reqcrm.tools(shown.length + tasks.length);
    if (board) {
      return `<div class="chips rq-bar">${views}${mine}${types ? `<span class="rq-bar__sep"></span>${types}` : ''}</div>${newTask}${tools}${flash}
        ${state.reqMsg ? `<p class="md-status is-error" role="status">${esc(state.reqMsg)}</p>` : ''}
        ${reqcrm.board(shown, tasks, { canWork: state.canWorkRequests })}`;
    }
    // Список: сначала открытые внутренние, потом клиентские (внутри — выбранный порядок); закрытых внутренних — 10 последних (при поиске — все)
    const open = tasks.filter((x) => x.stage === 'new' || x.stage === 'work');
    const closed = tasks.filter((x) => x.stage === 'done' || x.stage === 'lost');
    const taskHtml = (archiveView ? tasks : [...open, ...(state.reqFilter === 'all' ? (reqcrm.searching() ? closed : closed.slice(0, 10)) : [])]).map(reqcrm.taskCard).join('');
    if (!client) {
      return `<div class="chips rq-bar">${views}${mine}</div>${newTask}${tools}${flash}
        <div class="list">${taskHtml || `<div class="empty">${esc(t('rt.none'))}</div>`}</div>`;
    }
    return `
      <div class="chips rq-bar">${views}${mine}<span class="rq-bar__sep"></span>${types}<span class="rq-bar__sep"></span>${filters}</div>${newTask}${tools}${flash}
      ${state.reqMsg ? `<p class="md-status is-error" role="status">${esc(state.reqMsg)}</p>` : ''}
      ${taskHtml ? `<div class="list rt-list">${taskHtml}</div>` : ''}
      ${state.reqFilter === 'archive' ? `<p class="muted" style="margin:0 0 10px">${esc(t('req.archiveHint'))}</p>` : ''}
      ${type === 'internal' ? (taskHtml ? '' : `<div class="empty">${esc(t('rt.none'))}</div>`) : `<div class="list">
        ${shown.length ? shown.map((r) => renderRequest(r, { inList: true })).join('') : `<div class="empty">${esc(t(reqcrm.searching() ? 'rq.notFound' : 'req.none'))}</div>`}
      </div>`}`;
  }

  /** Ник Telegram клиента без @ (только допустимые символы) или '' */
  const tgNick = (r) => { const u = String(r.clientUsername || '').trim().replace(/^@/, ''); return /^\w{3,32}$/.test(u) ? u : ''; };

  function renderRequest(r, { inList = false } = {}) {
    const phoneDigits = String(r.clientPhone || '').replace(/\D/g, '');
    const nick = tgNick(r);
    const what = r.kind === 'question' ? `💬 ${t('req.questionLine')}` : [TYPE_ONE[r.vehicleType], r.model].filter(Boolean).join(' · ');
    const days = r.dateFrom && r.dateTo ? daysBetween(r.dateFrom, r.dateTo) : null;
    return `
      <article class="card req">
        <div class="req__head">
          <span class="req__id">#${r.id}</span>
          ${r.stage ? reqcrm.stagePill(r) : ''}
          ${r.status === 'taken' ? `<span class="pill pill--taken">${esc(t('req.takenBy', { name: r.takenBy || '' }))}</span>` : r.stage ? '' : `<span class="pill pill--new">${esc(t('req.newPill'))}</span>`}
          ${r.kind === 'question' ? `<span class="pill">${esc(t('ov.question'))}</span>` : ''}
          ${r.mergedInto ? `<span class="pill">🔗 ${esc(t('req.mergedPill', { id: r.mergedInto }))}</span>` : r.archived ? `<span class="pill">${esc(t('req.archivedPill'))}</span>` : ''}
          <span class="muted" style="font-size:13px">${window.ChLogo.of(r.channel, 14)} ${esc(CHANNELS[r.channel] || r.channel)}${r.channel === 'site' ? ` · 📞 ${esc(t('bt.phoneOnly'))}` : ''}${r.lang ? ` · ${esc(LANGS[r.lang] || r.lang)}` : ''}</span>
          ${inList ? reqcrm.orderMark(r) : ''}
          <span class="req__time">${esc(dateTime(r.createdAt))}</span>
        </div>
        ${reqcrm.siteBlock(r.site)}
        ${what ? `<div class="req__line"><b>${esc(what)}</b></div>` : ''}
        ${r.dateFrom ? `<div class="req__line">📅 ${esc(shortDate(r.dateFrom))} – ${esc(shortDate(r.dateTo))} · ${esc(tn('n.days', days))}${r.estimateThb ? ` · ≈ ${esc(money(r.estimateThb))}` : ''}</div>` : ''}
        ${r.combo ? `<div class="req__line">🔀 <b>${esc(t('rq.combo'))}</b>${r.combo.total ? ` · ≈ ${esc(money(r.combo.total))}` : ''}${r.combo.segments.map((x, i) => `<br>${i + 1}) ${esc(shortDate(x.from))} – ${esc(shortDate(x.to))} · ${esc(x.model)} · ${esc(x.plate)}${x.total ? ` · ${esc(money(x.total))}` : ''}`).join('')}</div>` : ''}
        <div class="req__line">👤 ${esc(r.clientName || '—')}${r.clientPhone ? ` · ${esc(r.clientPhone)}` : ''}${nick ? ` · <a href="https://t.me/${nick}" target="_blank" rel="noopener">@${esc(nick)}</a>` : ''}</div>
        ${r.channel === 'telegram' && !nick && !r.clientPhone && can('clients.view') ? `<div class="req__line muted">ℹ️ ${esc(t('req.noTgNick', { chat: t('req.chat') }))}</div>` : ''}
        ${r.handoverTime ? `<div class="req__line">${esc(t(r.handover === 'delivery' ? 'req.delivery' : r.handover === 'pickup' ? 'req.pickup' : 'req.handover', { time: r.handoverTime }))}</div>` : ''}
        ${r.stay ? `<div class="req__line req__stay">📍 ${esc(t('req.stay'))}: <b>${esc(r.stay)}</b></div>` : ''}
        ${r.freeUnits ? `<div class="req__line muted">${esc(t('req.freePlates', { list: r.freeUnits }))}</div>` : ''}
        ${r.comment ? `<div class="req__line">💬 ${esc(t('req.clientComment'))}: ${esc(r.comment).replace(/\n/g, '<br>')}</div>` : ''}
        ${r.declinedBy.length ? `<div class="req__line muted">${esc(t('req.cant', { names: r.declinedBy.join(', ') }))}</div>` : ''}
        ${r.stage && !r.archived ? reqcrm.cardBlock(r) : ''}
        ${joinedLines(r)}
        ${reqWorkBlock(r)}
        ${phoneDigits || nick || state.canManageRequests ? `
          <div class="req__actions">
            ${phoneDigits ? `<a class="btn btn--small" href="tel:+${phoneDigits}">${esc(t('req.call'))}</a>
            <a class="btn btn--small" href="https://wa.me/${phoneDigits}" target="_blank" rel="noopener">💬 WhatsApp</a>` : ''}
            ${nick ? `<a class="btn btn--small" href="https://t.me/${nick}" target="_blank" rel="noopener">${window.ChLogo.tg(14)} Telegram</a>` : ''}
            ${state.canManageRequests ? `
            <button type="button" class="btn btn--small" data-req-archive="${r.id}" data-on="${r.archived ? '0' : '1'}">${esc(r.archived ? t('req.restore') : t('req.toArchive'))}</button>
            <button type="button" class="btn btn--small btn--danger-text" data-req-delete="${r.id}">${esc(t('req.delete'))}</button>` : ''}
          </div>` : ''}
      </article>`;
  }


  /**
   * Работа с заявкой из портала: взять в работу, «не могу», вернуть в новые, комментарий.
   * Взяли здесь — бот пишет в группы WhatsApp и Telegram, клиенту — кто им занимается.
   */
  function reqWorkBlock(r) {
    // «Переписка»: что клиент писал боту и менеджеру; ответить клиенту прямо отсюда
    // Всегда окно переписки в портале; переписки ещё нет (клиент не писал) — окно объяснит
    const chatBtn = `<button type="button" class="btn btn--small" data-req-chat="${r.id}">🗨 ${esc(t('req.chat'))}</button>`;
    const msg = state.reqWorkMsg?.id === r.id ? `<p class="md-status is-${state.reqWorkMsg.kind}" role="status">${esc(state.reqWorkMsg.text)}</p>` : '';
    if (!state.canWorkRequests || r.archived) return `${directLine(r)}${reqNotes(r)}${chatBtn ? `<div class="req__actions req__work">${chatBtn}</div>` : ''}${msg}`;
    const btns = [];
    if (r.status === 'new') {
      btns.push(`<button type="button" class="btn btn--small btn--primary" data-req-take="${r.id}">✋ ${esc(t('req.take'))}</button>`);
      if (!r.declinedBy.includes(state.user?.name)) btns.push(`<button type="button" class="btn btn--small" data-req-decline="${r.id}">🙅 ${esc(t('req.decline'))}</button>`);
    } else if (r.status === 'taken' && (r.mine || state.canReleaseRequests)) {
      btns.push(`<button type="button" class="btn btn--small" data-req-release="${r.id}">↩ ${esc(t('req.release'))}</button>`);
    }
    // «🤝 Передать» — кто ведёт заявку; владелец и админ — любую (новую — сразу назначить)
    if (mayHandover(r) && state.reqHand !== r.id) btns.push(`<button type="button" class="btn btn--small" data-req-hand="${r.id}">🤝 ${esc(t('req.pass'))}</button>`);
    if (state.reqComment !== r.id) btns.push(`<button type="button" class="btn btn--small" data-req-comment="${r.id}">💬 ${esc(t('req.comment'))}</button>`);
    if (chatBtn) btns.push(chatBtn);
    if (state.reqMerge?.id !== r.id) btns.push(`<button type="button" class="btn btn--small" data-req-merge="${r.id}">🔗 ${esc(t('req.merge'))}</button>`);
    // «📱 Веду с личного номера» — кто взял заявку (или владелец и админ); снять — он же
    const mayDirect = r.status === 'taken' && (r.mine || state.canReleaseRequests);
    if (mayDirect && !r.direct && state.reqDirect !== r.id) btns.push(`<button type="button" class="btn btn--small" data-req-direct="${r.id}">📱 ${esc(t('req.direct'))}</button>`);
    if (r.direct && (mayDirect || r.direct.byEmail === state.user?.email)) btns.push(`<button type="button" class="btn btn--small" data-req-direct-off="${r.id}">🤖 ${esc(t('req.directOff'))}</button>`);
    const directForm = state.reqDirect === r.id ? `
      <form class="req-note-form req-direct-form" data-req-direct-form="${r.id}">
        <p class="muted">${esc(t('req.directHint'))}</p>
        <div class="req__actions">
          <select class="search" name="channel" aria-label="${esc(t('req.directWhere'))}">
            <option value="whatsapp">💬 WhatsApp</option><option value="telegram">✈️ Telegram</option><option value="phone">📞 ${esc(t('req.direct.phone'))}</option>
          </select>
          <input class="search" name="contact" maxlength="60" autocomplete="off" placeholder="${esc(t('req.directPh'))}" aria-label="${esc(t('req.directPh'))}">
        </div>
        <div class="req__actions"><button type="submit" class="btn btn--small btn--primary">${esc(t('req.directSave'))}</button>
          <button type="button" class="btn btn--small" data-req-direct-cancel>${esc(t('req.cancel'))}</button></div>
      </form>` : '';
    const form = state.reqComment === r.id ? `
      <form class="req-note-form" data-req-note-form="${r.id}">
        <textarea class="search" name="text" rows="2" maxlength="2000" placeholder="${esc(t('req.commentPh'))}" required></textarea>
        <div class="req__actions"><button type="submit" class="btn btn--small btn--primary">${esc(t('req.commentSave'))}</button>
          <button type="button" class="btn btn--small" data-req-comment-cancel>${esc(t('req.cancel'))}</button></div>
      </form>` : '';
    return `${directLine(r)}${reqNotes(r)}<div class="req__actions req__work">${btns.join('')}</div>${form}${directForm}${handForm(r)}${mergeForm(r)}${msg}`;
  }

  /** Кому можно передать: все из списка, кроме того, кто уже ведёт заявку */
  const handTargets = (r) => (state.team || []).filter((x) => !(r.status === 'taken' && x.name === r.takenBy));
  const mayHandover = (r) => (r.status === 'taken' ? r.mine || state.canReleaseRequests : r.status === 'new' && state.canReleaseRequests)
    && handTargets(r).length > 0;

  /**
   * «🤝 Передать»: кому, что сделано и что осталось, сообщить ли клиенту. Вёл с личного номера —
   * предупреждение: у клиента нет номера нового сотрудника, отметка снимется.
   */
  function handForm(r) {
    if (state.reqHand !== r.id) return '';
    const opts = handTargets(r).map((x) => `<option value="${esc(String(x.id))}">${esc(x.me ? t('req.passMe', { name: x.name }) : x.name)}</option>`).join('');
    const d = r.direct;
    const where = d ? `${d.channel === 'phone' ? `📞 ${t('req.direct.phone')}` : DIRECT_ICON[d.channel] || d.channel}${d.contact ? ` ${d.contact}` : ''}` : '';
    return `
      <form class="req-note-form req-hand-form" data-req-hand-form="${r.id}">
        <p class="muted">${esc(t(r.status === 'new' ? 'req.passHintNew' : 'req.passHint', { id: r.id }))}</p>
        ${d ? `<p class="md-status is-warn req-hand-warn">⚠️ ${esc(t('req.passDirect', { name: d.by || r.takenBy || '—', where }))}</p>` : ''}
        <select class="search" name="to" required aria-label="${esc(t('req.passTo'))}"><option value="">${esc(t('req.passPick'))}</option>${opts}</select>
        <textarea class="search" name="comment" rows="2" maxlength="500" placeholder="${esc(t('req.passComment'))}" aria-label="${esc(t('req.passComment'))}"></textarea>
        ${r.hasChat ? `<label class="req-hand-tell"><input type="checkbox" name="tell" checked> <span>${esc(t('req.passTell'))}</span></label>` : ''}
        <div class="req__actions"><button type="submit" class="btn btn--small btn--primary">🤝 ${esc(t('req.passDo'))}</button>
          <button type="button" class="btn btn--small" data-req-hand-cancel>${esc(t('req.cancel'))}</button></div>
      </form>`;
  }

  /**
   * «🔗 Объединить»: другие заявки того же клиента за 30 дней (или номер вручную) —
   * выбранная присоединяется к этой: её данные и комментарии сюда, она — в архив.
   */
  function mergeForm(r) {
    const m = state.reqMerge;
    if (m?.id !== r.id) return '';
    if (m.pair) return mergePair(r, m);
    const list = m.list == null ? `<p class="muted">…</p>`
      : m.list.length ? `<div class="req__actions">${m.list.map((c) => `
          <button type="button" class="btn btn--small" data-req-merge-do="${r.id}" data-other="${c.id}">#${c.id} · ${esc(dateTime(c.createdAt))} · ${c.kind === 'question' ? `💬 ${esc(t('ov.question'))}: ` : ''}${esc(c.line || '—')}${c.stage ? ` · ${esc(t(`rq.stage.${c.stage}`))}` : ''}</button>`).join('')}</div>`
        : `<p class="muted">${esc(t('req.mergeNone'))}</p>`;
    return `
      <form class="req-note-form" data-req-merge-form="${r.id}">
        <p class="muted">${esc(t('req.mergeHint', { id: r.id }))}</p>
        ${list}
        <div class="req__actions">
          <input class="search" name="other" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off" placeholder="${esc(t('req.mergePh'))}" aria-label="${esc(t('req.mergePh'))}">
          <button type="submit" class="btn btn--small btn--primary">${esc(t('req.mergeDo'))}</button>
          <button type="button" class="btn btn--small" data-req-merge-cancel>${esc(t('req.cancel'))}</button>
        </div>
      </form>`;
  }

  /** Обе заявки рядом перед объединением: чем отличаются — выделено; отличия есть — «Всё равно объединить» */
  function mergePair(r, m) {
    const { main, other, diffs } = m.pair;
    const row = (label, get, kind) => {
      const [a, b] = [get(main), get(other)];
      if (!a && !b) return '';
      return `<tr${diffs.includes(kind) ? ' class="is-diff"' : ''}><th scope="row">${esc(label)}</th><td>${esc(a || '—')}</td><td>${esc(b || '—')}</td></tr>`;
    };
    const who = (x) => [x.name, x.phone, x.username ? `@${x.username.replace(/^@/, '')}` : '', CHANNELS[x.channel] || x.channel].filter(Boolean).join(' · ');
    const dates = (x) => (x.from ? `${shortDate(x.from)} – ${shortDate(x.to || x.from)}` : '');
    const stage = (x) => [t(`rq.stage.${x.stage}`), x.takenBy].filter(Boolean).join(' · ');
    return `
      <div class="req-note-form req-merge">
        ${diffs.length ? `<p class="req-merge__warn" role="alert">⚠ ${esc(t('req.mergeDiff', { list: diffs.map((d) => t(`req.mergeDiff.${d}`)).join(', ') }))}</p>`
          : `<p class="muted">${esc(t('req.mergeSame'))}</p>`}
        <div class="req-merge__scroll"><table class="req-merge__t">
          <thead><tr><td></td><th scope="col">#${main.id}<small>${esc(t('req.mergeStays'))}</small></th><th scope="col">#${other.id}<small>${esc(t('req.mergeGoes'))}</small></th></tr></thead>
          <tbody>
            ${row(t('req.mergeRow.client'), who, 'client')}
            ${row(t('req.mergeRow.vehicle'), (x) => x.model || TYPE_ONE[x.type] || '', 'vehicle')}
            ${row(t('req.mergeRow.dates'), dates, 'dates')}
            ${row(t('req.mergeRow.comment'), (x) => x.comment, '')}
            ${row(t('req.mergeRow.stage'), stage, '')}
          </tbody>
        </table></div>
        <div class="req__actions">
          <button type="button" class="btn btn--small ${diffs.length ? 'btn--danger-text' : 'btn--primary'}" data-req-merge-yes="${r.id}" data-other="${other.id}"${m.busy ? ' disabled' : ''}>${esc(t(diffs.length ? 'req.mergeAnyway' : 'req.mergeYes', { id: main.id, other: other.id }))}</button>
          <button type="button" class="btn btn--small" data-req-merge-back="${r.id}">${esc(t('req.mergeBack'))}</button>
          <button type="button" class="btn btn--small" data-req-merge-cancel>${esc(t('req.cancel'))}</button>
        </div>
      </div>`;
  }

  /** «✂ Разъединить» — у присоединённой заявки и у главной (по строке на каждую присоединённую) */
  function joinedLines(r) {
    const btn = (id) => (state.canWorkRequests ? ` <button type="button" class="btn btn--small" data-req-split="${id}" data-on="${r.id}">✂ ${esc(t('req.split'))}</button>` : '');
    const own = r.mergedInto && r.canSplit ? `<div class="req__line req-joined">🔗 ${esc(t('req.mergedPill', { id: r.mergedInto }))}${btn(r.id)}</div>` : '';
    return own + (r.joined || []).map((x) => `<div class="req__line req-joined">🔗 ${esc(t('req.joinedLine', { id: x.id }))}${x.line ? ` · ${esc(x.line)}` : ''}${x.by ? ` · ${esc(x.by)}` : ''}${btn(x.id)}</div>`).join('');
  }

  async function doSplit(id, on) {
    if (!window.confirm(t('req.splitConfirm', { id }))) return;
    try {
      await api('/requests/split', { body: { id } });
      state.reqWorkMsg = { id: on, kind: 'ok', text: t('req.splitOk', { id }) };
    } catch (err) {
      state.reqWorkMsg = { id: on, kind: 'error', text: err.code === 'no_snapshot' ? t('req.splitOld', { id }) : t('req.actionFailed') };
    }
    await loadData();
    render();
  }

  async function openMerge(id) {
    state.reqMerge = { id, list: null };
    state.reqWorkMsg = null;
    render();
    try {
      const data = await api(`/requests/merge?id=${id}`);
      if (state.reqMerge?.id === id) state.reqMerge.list = data.candidates || [];
    } catch {
      if (state.reqMerge?.id === id) state.reqMerge.list = [];
    }
    render();
  }

  const mergeError = (err, other) => (err.code === 'not_found' ? t('req.mergeNotFound', { other })
    : err.code === 'already_merged' ? t('req.mergeAlready')
      : err.code === 'other_has_deal' ? t('req.mergeHasDeal', { other }) : t('req.actionFailed'));

  /** Сначала показываем обе заявки рядом: в номере легко ошибиться */
  async function compareMerge(id, other) {
    if (!other || other === id) return;
    state.reqWorkMsg = null;
    try {
      const pair = await api(`/requests/merge?id=${id}&other=${other}`);
      if (state.reqMerge?.id === id) state.reqMerge.pair = pair;
    } catch (err) {
      state.reqWorkMsg = { id, kind: 'error', text: mergeError(err, other) };
    }
    render();
  }

  /** Сотрудник видел обе заявки и нажал кнопку — confirm. Пока смотрел, заявки поменялись — сервер покажет заново */
  async function doMerge(id, other) {
    const seen = state.reqMerge?.pair;
    if (!seen || state.reqMerge.busy) return;
    state.reqMerge.busy = true;
    try {
      await api('/requests/merge', { body: { id, other, confirm: seen.diffs.length > 0 } });
      state.reqMerge = null;
      state.reqWorkMsg = { id, kind: 'ok', text: t('req.mergedOk', { id, other }) };
    } catch (err) {
      if (err.code === 'need_confirm') state.reqMerge = { ...state.reqMerge, busy: false, pair: err.data };
      else {
        state.reqMerge = { ...state.reqMerge, busy: false };
        state.reqWorkMsg = { id, kind: 'error', text: mergeError(err, other) };
      }
    }
    await loadData();
    render();
  }

  /** Бот сам этому клиенту не пишет — почему; «молчит больше 3 дней» — только пока заявка открыта */
  function quietLine(r) {
    const x = r.botQuiet;
    if (!x || r.archived || (x.why === 'stale' && !['new', 'work'].includes(r.stage))) return '';
    return `<div class="req__line req-direct">${{ stop: '🔕', stale: '💤' }[x.why] || '🚫'} ${esc(t(`bt.quiet.${x.why}`, { date: dateTime(x.at) }))}</div>`;
  }

  /** Менеджер ведёт клиента со своего номера: кто, откуда, с какого времени */
  const DIRECT_ICON = { whatsapp: '💬 WhatsApp', telegram: '✈️ Telegram', phone: '📞' };
  function directLine(r) {
    const d = r.direct;
    if (!d) return quietLine(r);
    const where = d.channel === 'phone' ? `📞 ${t('req.direct.phone')}` : DIRECT_ICON[d.channel] || d.channel;
    return `<div class="req__line req-direct">📱 ${esc(t('req.directLine', { name: d.by || '—', where: `${where}${d.contact ? ` ${d.contact}` : ''}`, time: dateTime(d.at) }))}</div>`;
  }

  function reqNotes(r) {
    const list = r.notes || [];
    if (!list.length) return '';
    const lostText = (x) => { const [k, ...rest] = String(x || '').split(': '); return [I18N.en[`rq.lost.${k}`] ? t(`rq.lost.${k}`) : k, ...rest].filter(Boolean).join(': '); };
    const what = (n) => (n.kind === 'comment' || n.kind === 'bot' || n.kind === 'merge' ? n.text
      : n.kind === 'stage' ? `${t('req.note.stage')} → «${t(`rq.stage.${n.text}`)}»`
        : n.kind === 'lost' ? `${t('req.note.lost')}${n.text ? ` (${lostText(n.text)})` : ''}`
          : n.kind === 'direct' ? `📱 ${t('req.note.direct')}${n.text ? ` (${String(n.text).replace(/^phone/, t('req.direct.phone')).replace(/^whatsapp/, 'WhatsApp').replace(/^telegram/, 'Telegram')})` : ''}`
            : n.kind === 'direct_off' ? `🤖 ${t('req.note.direct_off')}`
              : n.kind === 'link' || n.kind === 'unlink' ? (() => { const [k, w] = String(n.text || '').split('|'); return `🔗 ${t(`req.note.${n.kind}`, { kind: t(`rq.kind.${k === 'rent' ? 'rent' : 'booking'}`), what: w || '' })}`; })()
              : n.kind === 'direct_ai' ? `📱 ${t('req.note.direct_ai', { where: n.text === 'phone' ? t('req.direct.phone') : n.text === 'telegram' ? 'Telegram' : 'WhatsApp' })}`
              : n.kind === 'sn_bot' ? t('req.note.sn_bot')
              : n.kind === 'handover' ? `🤝 ${t('req.note.handover')}: ${n.text || ''}`
              : n.kind === 'sender' ? ({ staff: `👷 ${t('req.note.senderStaff')}`, agent: `🤝 ${t('req.note.senderAgent')}`, b2b: `🏢 ${t('req.note.senderB2b')}` }[n.text] || `🙋 ${t('req.note.senderClient')}`)
          : t(`req.note.${n.kind}`) + (n.text ? ` (${n.text})` : ''));
    return `<ul class="req-notes">${list.map((n) => `<li><span class="muted">${esc(dateTime(n.at))} · ${esc(n.by === '@ai' ? t('req.note.byAi') : n.by === '@auto' ? t('req.note.byAuto') : n.by || '—')}:</span> ${{ comment: '💬 ', bot: '🤖 ', merge: '🔗 ' }[n.kind] || ''}${esc(what(n))}</li>`).join('')}</ul>`;
  }

  async function reqWork(action, id, body = {}) {
    state.reqWorkMsg = null;
    try {
      const out = await api(`/requests/${action}`, { body: { id, ...body } });
      if (action === 'comment') state.reqComment = null;
      if (action === 'direct') state.reqDirect = null;
      if (action === 'handover') state.reqHand = null;
      const text = action === 'handover'
        ? [t(out.told ? 'req.passOkTold' : 'req.passOk', { id, name: out.takenBy || '' }), out.directWas ? t('req.passDirectOk') : ''].filter(Boolean).join(' ')
        : { take: t('req.tookOk', { id }), decline: t('req.declinedOk'), release: t('req.releasedOk'), comment: t('req.commentOk'), direct: body.off ? t('req.directOffOk') : t('req.directOk') }[action];
      state.reqWorkMsg = { id, kind: 'ok', text };
    } catch (err) {
      const text = err.code === 'already_taken' ? t('req.alreadyTaken', { name: err.data?.by || '—' })
        : err.code === 'not_yours' ? t('req.notYours') : err.code === 'not_new' || err.code === 'not_taken' ? t('req.changed')
          : err.code === 'take_first' ? t('req.directTakeFirst')
            : err.code === 'same' ? t('req.passSame') : err.code === 'bad_target' ? t('req.passBad')
              : err.code === 'archived' || err.code === 'changed' ? t('req.changed') : t('req.actionFailed');
      state.reqWorkMsg = { id, kind: 'error', text };
    }
    await loadData();
    render();
  }

  /* --------------------------------------------- Website: фото и описания */

  async function loadModels() {
    try {
      const data = await api('/models');
      state.models = data.models || [];
      state.canEdit = Boolean(data.canEdit);
      state.maxGallery = data.maxGallery || 12;
      if (state.tab === 'site') render();
    } catch (err) {
      if (err.status === 401) return showLogin('email', err.code === 'no_access' ? ERRORS.no_access : '');
      showDataError(t('site.loadFailed'));
    }
  }

  const isPhotoFill = (photo) => /\.jpe?g$/i.test(photo || '');
  const TYPE_ICON = { scooter: '🛵', motorcycle: '🏍', car: '🚗' };

  function filteredModels() {
    const q = state.filters.q.trim().toLowerCase();
    return (state.models || []).filter((m) => (state.filters.type === 'all' || m.type === state.filters.type)
      && (!q || m.model.toLowerCase().includes(q)));
  }

  function renderSite() {
    if (!state.models) return loadingBox();
    const list = filteredModels();
    const noPhoto = state.models.filter((m) => m.onSite && !m.photo).length;
    const typeChips = [['all', t('filter.allTypes')], ...Object.entries(TYPES)].map(([id, label]) =>
      `<button type="button" class="chip" data-filter="type" data-value="${id}" aria-pressed="${state.filters.type === id}">${esc(label)}</button>`).join('');
    return `
      <div class="toolbar">
        <input class="search" type="search" placeholder="${esc(t('site.search'))}" value="${esc(state.filters.q)}" data-search autocomplete="off" />
        <div class="chips">${typeChips}</div>
      </div>
      <div class="result-count">${esc(tn('n.models', list.length))}${noPhoto ? ` · <span class="warn">${esc(t('site.noPhoto', { n: noPhoto }))}</span>` : ''}${state.canEdit ? '' : ` · ${esc(t('site.viewOnly'))}`}</div>
      <div class="mgrid">${list.length ? list.map(renderModelCard).join('') : nothingFound()}</div>`;
  }

  function renderModelCard(m) {
    const change = m.lastChange ? esc(t('site.editedBy', { name: m.lastChange.by, date: dateTime(m.lastChange.at) })) : '';
    return `
      <article class="card mcard">
        <div class="mframe${isPhotoFill(m.photo) ? ' is-photo' : ''}">
          ${m.photo ? `<img src="${esc(m.photo)}" alt="${esc(m.model)}" loading="lazy" />` : `<span class="mframe__empty">${TYPE_ICON[m.type] || '🚘'}</span>`}
        </div>
        <div class="mcard__body">
          <div class="mcard__title">${esc(m.model)}</div>
          <div class="mcard__desc">${m.descriptions?.[lang] || m.description ? esc(m.descriptions?.[lang] || m.description) : `<span class="muted">${esc(t('site.noDesc'))}</span>`}</div>
          <div class="mcard__meta">${esc(TYPE_ONE[m.type] || '—')} · ${esc(t('site.inFleet', { n: m.units }))}${m.gallery?.length ? ` · 📷 ${esc(tn('n.photos', m.gallery.length + 1))}` : ''}</div>
          ${m.onSite ? '' : `<div><span class="tag">${esc(t('site.notOnSite'))}</span></div>`}
          ${change ? `<div class="mcard__meta">${change}</div>` : ''}
          ${state.canEdit ? `<button type="button" class="btn btn--small" data-edit-model="${esc(m.model)}">${esc(t('site.edit'))}</button>` : ''}
        </div>
      </article>`;
  }

  /* Фото готовим в браузере: уменьшаем, по желанию убираем белый фон,
     обрезаем пустые края. На сервер уходит готовый файл: webp/png — техника
     целиком в рамке, jpg — фото на всю карточку (как на сайте). */

  const MAX_SOURCE = 1600; // сначала уменьшаем огромные фото с телефона (результат — до 1280–1600 px)
  const CUTOUT_BOX = { w: 1280, h: 880 };
  const PHOTO_MAX_W = 1600;
  const MAX_UPLOAD = 4 * 1024 * 1024;

  async function decodeFile(file) {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(file); } catch { /* ниже — запасной способ */ }
    }
    const url = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  }

  /**
   * Фото техники → JPEG для сервера с меткой: отпечаток картинки (dHash), sha256 исходного файла
   * и когда снято (EXIF, иначе дата файла). По метке сервер узнаёт при возврате старое фото с выдачи
   */
  async function shotWithMark(file, maxSide) {
    const canvas = await shrink(file, maxSide);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    if (blob) {
      try { blob.mark = { ph: dHash(canvas), sha: await fileSha(file), shot: await shotDate(file) }; } catch { /* без метки */ }
    }
    freeImage(canvas);
    return blob;
  }

  /**
   * Освободить память картинки. Открытое фото с телефона (12–50 Мп) занимает 50–200 МБ, и браузер сам отдаёт
   * эту память не сразу: на десятках фото подряд телефону её не хватало, и загрузка срывалась
   */
  function freeImage(source) {
    if (source?.close) source.close();
    else if (source?.getContext) { source.width = 0; source.height = 0; }
  }

  /** Файл → уменьшенная картинка; само фото сразу убираем из памяти */
  async function shrink(file, maxSide) {
    const source = await decodeFile(file);
    try { return toCanvas(source, maxSide); } finally { freeImage(source); }
  }

  /** Отпечаток картинки: 9×8 средних яркостей, бит — «правая клетка светлее левой» (16 hex) */
  function dHash(source) {
    const W = 288;
    const H = 256; // клетки по 32×32
    const small = document.createElement('canvas');
    small.width = W;
    small.height = H;
    const g = small.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(source, 0, 0, W, H);
    const d = g.getImageData(0, 0, W, H).data;
    const cell = new Float64Array(72);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        cell[(y >> 5) * 9 + (x >> 5)] += d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
      }
    }
    let hex = '';
    for (let r = 0; r < 8; r++) {
      let byte = 0;
      for (let c = 0; c < 8; c++) byte = (byte << 1) | (cell[r * 9 + c] < cell[r * 9 + c + 1] ? 1 : 0);
      hex += byte.toString(16).padStart(2, '0');
    }
    return hex;
  }

  async function fileSha(file) {
    if (!window.crypto?.subtle || file.size > 25e6) return '';
    const buf = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  /** Когда снято: дата из EXIF (время телефона, без пояса — Бангкок), иначе дата файла */
  async function shotDate(file) {
    let exif = '';
    try { exif = exifDate(new DataView(await file.slice(0, 256 * 1024).arrayBuffer())); } catch { /* нет EXIF */ }
    if (exif) return exif;
    return file.lastModified ? new Date(file.lastModified).toISOString() : '';
  }

  function exifDate(v) {
    if (v.getUint16(0) !== 0xffd8) return '';
    let p = 2;
    while (p + 10 < v.byteLength) {
      const marker = v.getUint16(p);
      if (marker === 0xffe1 && v.getUint32(p + 4) === 0x45786966) { // «Exif»
        const t = p + 10;
        const le = v.getUint16(t) === 0x4949;
        const u16 = (o) => v.getUint16(t + o, le);
        const u32 = (o) => v.getUint32(t + o, le);
        const str = (e) => {
          const n = u32(e + 4);
          const at = n > 4 ? u32(e + 8) : e + 8;
          let out = '';
          for (let i = 0; i < Math.min(n, 40) - 1; i++) out += String.fromCharCode(v.getUint8(t + at + i));
          return out;
        };
        const tags = (ifd) => {
          const out = {};
          for (let i = 0, n = u16(ifd); i < n && i < 300; i++) out[u16(ifd + 2 + i * 12)] = ifd + 2 + i * 12;
          return out;
        };
        const ifd0 = tags(u32(4));
        const ex = ifd0[0x8769] ? tags(u32(ifd0[0x8769] + 8)) : {};
        const dt = ex[0x9003] ? str(ex[0x9003]) : (ifd0[0x0132] ? str(ifd0[0x0132]) : '');
        const off = ex[0x9011] ? str(ex[0x9011]) : '';
        const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(dt);
        if (!m) return '';
        const zone = /^[+-]\d\d:\d\d$/.test(off) ? off : '+07:00';
        return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${zone}`;
      }
      if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) break;
      p += 2 + v.getUint16(p + 2);
    }
    return '';
  }

  function toCanvas(source, maxSide) {
    const w = source.width;
    const h = source.height;
    const k = Math.min(1, maxSide / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * k));
    canvas.height = Math.max(1, Math.round(h * k));
    canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  /** Есть ли прозрачность и белые ли углы (тогда фото «вырезанное») */
  function analyze(canvas) {
    const { width: w, height: h } = canvas;
    const data = canvas.getContext('2d').getImageData(0, 0, w, h).data;
    let transparent = 0;
    for (let i = 3; i < data.length; i += 4 * 7) if (data[i] < 250) transparent++;
    const white = (x, y) => { const i = (y * w + x) * 4; return data[i] > 238 && data[i + 1] > 238 && data[i + 2] > 238; };
    const corners = [[2, 2], [w - 3, 2], [2, h - 3], [w - 3, h - 3]].filter(([x, y]) => white(Math.max(0, x), Math.max(0, y))).length;
    return { hasAlpha: transparent > (data.length / 28) * 0.01, whiteCorners: corners >= 3 };
  }

  /* «Белый» — все каналы светлые и почти без цвета (фон студийного или вырезанного фото) */
  const WHITE_MIN = 228;
  const WHITE_SAT = 22;
  const isWhitePx = (d, i) => {
    if (d[i + 3] === 0) return false;
    const lo = Math.min(d[i], d[i + 1], d[i + 2]);
    return lo >= WHITE_MIN && Math.max(d[i], d[i + 1], d[i + 2]) - lo < WHITE_SAT;
  };

  /** Край рядом с убранным фоном: снимаем примесь белого — пиксель темнеет до цвета техники
      и становится полупрозрачным, без светлой каймы на тёмном сайте */
  function defringe(d, w, h, cleared, width) {
    const n = w * h;
    const ring = new Uint8Array(n);
    let edge = cleared;
    for (let step = 0; step < width; step++) {
      const next = new Uint8Array(n);
      for (let p = 0; p < n; p++) {
        if (!edge[p]) continue;
        const x = p % w;
        if (x > 0) next[p - 1] = 1;
        if (x < w - 1) next[p + 1] = 1;
        if (p >= w) next[p - w] = 1;
        if (p < n - w) next[p + w] = 1;
      }
      for (let p = 0; p < n; p++) if (next[p] && !cleared[p] && d[p * 4 + 3] > 0) ring[p] = 1;
      edge = next;
    }
    // Самый тёмный канал каждого пикселя техники (убранное и прозрачное — 255)
    const lo = new Uint8Array(n);
    for (let p = 0; p < n; p++) {
      const i = p * 4;
      lo[p] = cleared[p] || d[i + 3] === 0 ? 255 : Math.min(d[i], d[i + 1], d[i + 2]);
    }
    for (let p = 0; p < n; p++) {
      if (!ring[p]) continue;
      const x = p % w;
      const y = (p - x) / w;
      // Цвет техники рядом — самый тёмный пиксель в окне 5×5
      let ref = 255;
      for (let yy = Math.max(0, y - 2); yy <= Math.min(h - 1, y + 2); yy++) {
        for (let xx = Math.max(0, x - 2); xx <= Math.min(w - 1, x + 2); xx++) ref = Math.min(ref, lo[yy * w + xx]);
      }
      const span = 255 - ref;
      if (span < 40) continue; // светлая деталь — не трогаем
      const i = p * 4;
      const k = 1 - Math.min(1, Math.max(0, (lo[p] - ref) / span));
      if (k >= 0.999) continue;
      if (k < 0.04) { d[i + 3] = 0; continue; }
      for (let c = 0; c < 3; c++) d[i + c] = Math.max(0, Math.min(255, Math.round((d[i + c] - (1 - k) * 255) / k)));
      d[i + 3] = Math.round(d[i + 3] * k);
    }
  }

  /** Белый фон, соединённый с краями, становится прозрачным (заливка от краёв) */
  function removeWhite(canvas) {
    const ctx = canvas.getContext('2d');
    const { width: w, height: h } = canvas;
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    const isBg = (p) => {
      const i = p * 4;
      const max = Math.max(d[i], d[i + 1], d[i + 2]);
      return d[i + 3] > 0 && Math.min(d[i], d[i + 1], d[i + 2]) >= 236 && max - Math.min(d[i], d[i + 1], d[i + 2]) < 14;
    };
    // Очередь на типизированном массиве: каждый пиксель попадает в неё один раз
    const bg = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    let head = 0;
    let tail = 0;
    const visit = (p) => { if (!bg[p] && isBg(p)) { bg[p] = 1; queue[tail++] = p; } };
    for (let x = 0; x < w; x++) { visit(x); visit((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { visit(y * w); visit(y * w + w - 1); }
    while (head < tail) {
      const p = queue[head++];
      const x = p % w;
      if (x > 0) visit(p - 1);
      if (x < w - 1) visit(p + 1);
      if (p >= w) visit(p - w);
      if (p < w * (h - 1)) visit(p + w);
    }
    for (let p = 0; p < w * h; p++) if (bg[p]) d[p * 4 + 3] = 0;
    defringe(d, w, h, bg, 2);
    ctx.putImageData(img, 0, 0);
  }

  /**
   * Белое пятно внутри техники (между спицами, у руля), куда заливка от краёв не дошла:
   * нажали на пятно — оно и светлая кайма вокруг становятся прозрачными.
   * reach — сколько пикселей вокруг точки искать белое (палец неточный).
   */
  function eraseSpot(canvas, x0, y0, reach) {
    const ctx = canvas.getContext('2d');
    const { width: w, height: h } = canvas;
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    let seed = -1;
    let best = Infinity;
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const x = x0 + dx;
        const y = y0 + dy;
        const dist = dx * dx + dy * dy;
        if (x < 0 || y < 0 || x >= w || y >= h || dist > reach * reach || dist >= best) continue;
        if (isWhitePx(d, (y * w + x) * 4)) { best = dist; seed = y * w + x; }
      }
    }
    if (seed < 0) return { removed: 0 };
    const spot = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    let head = 0;
    let tail = 0;
    spot[seed] = 1;
    queue[tail++] = seed;
    while (head < tail) {
      const p = queue[head++];
      const x = p % w;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (q < 0 || q >= w * h || spot[q] || !isWhitePx(d, q * 4)) continue;
        spot[q] = 1;
        queue[tail++] = q;
      }
    }
    // Огромное белое место — это, скорее, белая деталь (крыло, бак, кузов), а не фон
    let solid = 0;
    for (let p = 0; p < w * h; p++) if (d[p * 4 + 3] > 0) solid++;
    if (tail > solid * 0.2) return { removed: 0, tooBig: true };
    for (let p = 0; p < w * h; p++) if (spot[p]) d[p * 4 + 3] = 0;
    defringe(d, w, h, spot, 2);
    ctx.putImageData(img, 0, 0);
    return { removed: tail };
  }

  /** Обрезать прозрачные края и оставить 3% воздуха вокруг техники */
  function trim(canvas) {
    const { width: w, height: h } = canvas;
    const d = canvas.getContext('2d').getImageData(0, 0, w, h).data;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (d[(y * w + x) * 4 + 3] > 8) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    if (x1 < 0) return canvas;
    const pad = Math.round(Math.max(x1 - x0, y1 - y0) * 0.03);
    const out = document.createElement('canvas');
    out.width = x1 - x0 + 1 + pad * 2;
    out.height = y1 - y0 + 1 + pad * 2;
    out.getContext('2d').drawImage(canvas, x0, y0, x1 - x0 + 1, y1 - y0 + 1, pad, pad, x1 - x0 + 1, y1 - y0 + 1);
    return out;
  }

  function fitInto(canvas, maxW, maxH) {
    const k = Math.min(1, maxW / canvas.width, maxH / canvas.height);
    if (k === 1) return canvas;
    const out = document.createElement('canvas');
    out.width = Math.round(canvas.width * k);
    out.height = Math.round(canvas.height * k);
    const ctx = out.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, out.width, out.height);
    return out;
  }

  function processPhoto() {
    const ed = state.editing;
    if (!ed?.source) return;
    let result;
    if (ed.mode === 'cutout') {
      const work = toCanvas(ed.source, MAX_SOURCE);
      if (ed.removeWhite && !ed.info.hasAlpha) removeWhite(work);
      result = fitInto(trim(work), CUTOUT_BOX.w, CUTOUT_BOX.h);
      // Убранные нажатием белые пятна — заново на свежем результате
      for (const spot of ed.spots || []) eraseSpot(result, spot.x, spot.y, spot.reach);
    } else {
      // Фото на всю карточку — без прозрачности, на белом фоне
      const work = toCanvas(ed.source, MAX_SOURCE);
      const flat = document.createElement('canvas');
      flat.width = work.width;
      flat.height = work.height;
      const ctx = flat.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, flat.width, flat.height);
      ctx.drawImage(work, 0, 0);
      result = fitInto(flat, PHOTO_MAX_W, PHOTO_MAX_W);
    }
    ed.result = result;
    const preview = $('#md-canvas');
    preview.width = result.width;
    preview.height = result.height;
    preview.getContext('2d').drawImage(result, 0, 0);
    preview.hidden = false;
    $('#md-current').hidden = true;
    $('#md-empty').hidden = true;
    $('#md-frame').classList.toggle('is-photo', ed.mode === 'photo');
    document.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === ed.mode)));
    $('#md-white-wrap').hidden = ed.mode !== 'cutout' || ed.info.hasAlpha;
    showSpotTools();
  }

  /* Белые пятна внутри техники: подсказка, «Отменить» и кнопка для уже сохранённого фото */
  function showSpotTools() {
    const ed = state.editing;
    const erasing = Boolean(ed?.result && ed.mode === 'cutout');
    $('#md-spots').hidden = !erasing;
    $('#md-spots-undo').hidden = !erasing || !ed.spots?.length;
    $('#md-frame').classList.toggle('is-erasing', erasing);
    // Сохранённое вырезанное фото можно почистить, не выбирая файл заново
    $('#md-clean').hidden = !ed || Boolean(ed.source) || !ed.main || ed.main.full || !isLocal(ed.main.src);
  }

  function onPreviewTap(event) {
    const ed = state.editing;
    if (!ed?.result || ed.mode !== 'cutout') return;
    const canvas = $('#md-canvas');
    const box = canvas.getBoundingClientRect();
    // Картинка вписана в рамку (object-fit: contain): находим её на экране
    const scale = Math.min(box.width / canvas.width, box.height / canvas.height);
    const left = box.left + (box.width - canvas.width * scale) / 2;
    const top = box.top + (box.height - canvas.height * scale) / 2;
    const x = Math.round((event.clientX - left) / scale);
    const y = Math.round((event.clientY - top) / scale);
    if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return;
    const spot = { x, y, reach: Math.max(3, Math.round(12 / scale)) };
    const done = eraseSpot(ed.result, spot.x, spot.y, spot.reach);
    if (!done.removed) {
      setModelStatus(t(done.tooBig ? 'md.spotTooBig' : 'md.spotNone'), 'error');
      return;
    }
    ed.spots = [...(ed.spots || []), spot];
    canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    canvas.getContext('2d').drawImage(ed.result, 0, 0);
    setModelStatus(t('md.spotDone'), 'ok');
    showSpotTools();
  }

  function undoSpot() {
    const ed = state.editing;
    if (!ed?.spots?.length) return;
    ed.spots = ed.spots.slice(0, -1);
    processPhoto();
    setModelStatus('');
  }

  /** Почистить уже сохранённое фото: берём его с сервера как новый файл */
  async function cleanCurrentPhoto() {
    const ed = state.editing;
    if (!ed?.main || ed.main.full) return;
    setModelStatus(t('md.preparing'));
    try {
      const res = await fetch(ed.main.src, { credentials: 'same-origin' });
      if (!res.ok) throw new Error('fetch');
      const source = await decodeFile(await res.blob());
      if (state.editing !== ed) return;
      ed.source = source;
      ed.info = analyze(toCanvas(source, 400));
      ed.mode = 'cutout';
      ed.removeWhite = true;
      ed.spots = [];
      $('#md-white').checked = true;
      $('#md-options').hidden = false;
      processPhoto();
      setModelStatus(t('md.spotStart'));
    } catch {
      setModelStatus(t('md.badFile'), 'error');
    }
  }

  function encode(canvas, mode, quality = 0.86) {
    const toBlob = (type, q) => new Promise((resolve) => canvas.toBlob(resolve, type, q));
    if (mode === 'photo') return toBlob('image/jpeg', quality);
    // Не все браузеры умеют сохранять webp (старый Safari) — тогда png
    return toBlob('image/webp', 0.88).then((blob) => (blob && blob.type === 'image/webp' ? blob : toBlob('image/png')));
  }

  /* Галерея: обычные фото уменьшаем до 1280 px (jpg), прозрачные — как
     главное фото (webp). К каждому — миниатюра для ряда под каруселью. */

  const GALLERY_MAX = 1280;
  const THUMB_BOX = { w: 320, h: 220 };

  async function galleryItem(file) {
    const source = await decodeFile(file);
    const { hasAlpha } = analyze(toCanvas(source, 400));
    const mode = hasAlpha ? 'cutout' : 'photo';
    let result;
    if (hasAlpha) {
      result = fitInto(trim(toCanvas(source, MAX_SOURCE)), CUTOUT_BOX.w, CUTOUT_BOX.h);
    } else {
      const work = toCanvas(source, GALLERY_MAX);
      result = document.createElement('canvas');
      result.width = work.width;
      result.height = work.height;
      const ctx = result.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, result.width, result.height);
      ctx.drawImage(work, 0, 0);
    }
    source.close?.();
    const blob = await encode(result, mode, 0.82);
    const thumb = await encode(fitInto(result, THUMB_BOX.w, THUMB_BOX.h), mode, 0.8);
    if (!blob) throw new Error('encode');
    return { src: '', blob, thumb, preview: URL.createObjectURL(blob), full: mode === 'photo' };
  }

  const itemImage = (item) => item.preview || item.src;
  const isLocal = (src) => /^\/(img|uploads)\//.test(src || '');

  function renderGallery() {
    const ed = state.editing;
    if (!ed) return;
    const last = ed.gallery.length - 1;
    $('#md-gcount').textContent = t('md.count', { n: ed.gallery.length, max: state.maxGallery || 12 });
    $('#md-ggrid').dataset.empty = t('md.noGallery');
    $('#md-ggrid').innerHTML = ed.gallery.map((item, i) => {
      const src = itemImage(item);
      const picture = item.preview || isLocal(src)
        ? `<img src="${esc(src)}" alt="" loading="lazy" />`
        : `<span class="md-gitem__link">🔗 ${esc(src)}</span>`;
      return `
        <div class="md-gitem">
          <div class="mframe${item.full ? ' is-photo' : ''}">${picture}${item.src ? '' : `<span class="md-gitem__new">${esc(t('md.new'))}</span>`}</div>
          <div class="md-gitem__tools">
            <button type="button" data-gmove="-1" data-i="${i}" aria-label="${esc(t('md.left'))}"${i === 0 ? ' disabled' : ''}>◀</button>
            <button type="button" data-gmain data-i="${i}" aria-label="${esc(t('md.main'))}" title="${esc(t('md.main'))}">★</button>
            <button type="button" data-gmove="1" data-i="${i}" aria-label="${esc(t('md.right'))}"${i === last ? ' disabled' : ''}>▶</button>
            <button type="button" data-gdel data-i="${i}" aria-label="${esc(t('md.remove'))}" title="${esc(t('md.remove'))}">✕</button>
          </div>
        </div>`;
    }).join('');
  }

  /** Главное фото в рамке сверху: уже сохранённое или выбранное из галереи */
  function showMain() {
    const ed = state.editing;
    const src = ed.main ? itemImage(ed.main) : '';
    const current = $('#md-current');
    current.hidden = !src;
    if (src) current.src = src;
    $('#md-canvas').hidden = true;
    $('#md-empty').hidden = Boolean(src);
    $('#md-frame').classList.toggle('is-photo', Boolean(ed.main?.full));
    showSpotTools();
  }

  async function addGalleryFiles(files) {
    const ed = state.editing;
    if (!ed || !files.length) return;
    const room = (state.maxGallery || 12) - ed.gallery.length;
    const list = [...files].slice(0, Math.max(0, room));
    let failed = 0;
    for (const [i, file] of list.entries()) {
      setModelStatus(t('md.preparingN', { i: i + 1, n: list.length }));
      try {
        const item = await galleryItem(file);
        if (state.editing !== ed) return URL.revokeObjectURL(item.preview);
        ed.gallery.push(item);
        ed.galleryChanged = true;
        renderGallery();
      } catch {
        failed++;
      }
    }
    const notes = [];
    if (files.length > list.length) notes.push(t('md.onlyFit', { max: state.maxGallery || 12 }));
    if (failed) notes.push(t('md.failedFiles', { n: failed }));
    setModelStatus(notes.join(' ') || t('md.added'), notes.length ? 'error' : '');
  }

  function galleryAction(button) {
    const ed = state.editing;
    const i = Number(button.dataset.i);
    const item = ed?.gallery[i];
    if (!item) return;
    if (button.dataset.gmove) {
      const j = i + Number(button.dataset.gmove);
      if (j < 0 || j >= ed.gallery.length) return;
      [ed.gallery[i], ed.gallery[j]] = [ed.gallery[j], item];
    } else if ('gmain' in button.dataset) {
      // Прежнее главное фото встаёт на место выбранного; новое, ещё не сохранённое главное — отменяется
      ed.gallery.splice(i, 1, ...(ed.main ? [ed.main] : []));
      ed.main = item;
      ed.source = null;
      ed.result = null;
      $('#md-file').value = '';
      $('#md-options').hidden = true;
      showMain();
    } else if ('gdel' in button.dataset) {
      ed.gallery.splice(i, 1);
      if (item.preview) URL.revokeObjectURL(item.preview);
    }
    ed.galleryChanged = true;
    renderGallery();
  }

  async function uploadImage(url, blob) {
    if (blob.size > MAX_UPLOAD) throw Object.assign(new Error(), { code: 'body_too_large' });
    // Метка фото техники (отпечаток, дата съёмки) — в адресе, само фото — телом
    const mark = Object.entries(blob.mark || {}).filter(([, v]) => v).map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join('');
    const response = await fetch(`${API}${url}${mark && !url.includes('?') ? '?' : ''}${mark}`, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': blob.type }, body: blob
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(), { status: response.status, code: data.error, data });
    return data;
  }

  /** Новые фото галереи → на сервер (с миниатюрами), у каждого появляется адрес */
  async function uploadNewPhotos(ed) {
    const pending = [ed.main, ...ed.gallery].filter((item) => item && !item.src);
    for (const [i, item] of pending.entries()) {
      setModelStatus(t('md.uploadingN', { i: i + 1, n: pending.length }));
      const model = encodeURIComponent(ed.model);
      const data = await uploadImage(`/models/photo?model=${model}&gallery=1`, item.blob);
      item.src = data.photo;
      // Без миниатюры сайт покажет в ряду само фото — не повод останавливаться
      if (item.thumb) await uploadImage(`/models/thumb?model=${model}&photo=${encodeURIComponent(item.src)}`, item.thumb).catch(() => {});
    }
  }

  /* Описание на 4 языках: пишут на любом, «Перевести» заполняет остальные по словарю (specs.js) */

  const DESC_LANGS = ['en', 'ru', 'th', 'zh'];
  const descInput = (l) => document.querySelector(`[data-desc="${l}"]`);

  function setDescNote(text, kind = '') {
    const note = $('#md-desc-note');
    note.hidden = !text;
    note.textContent = text;
    note.className = `md-desc__note${kind ? ` is-${kind}` : ''}`;
  }

  /** С какого языка переводить: последнее изменённое поле, иначе первое заполненное */
  function descSource(ed) {
    if (ed.descSource && descInput(ed.descSource).value.trim()) return ed.descSource;
    return [lang, ...DESC_LANGS].find((l) => DESC_LANGS.includes(l) && descInput(l).value.trim()) || null;
  }

  function translateDescription() {
    const ed = state.editing;
    const from = ed && descSource(ed);
    if (!from) return setDescNote(t('md.writeFirst'), 'error');
    const text = descInput(from).value.trim();
    const unknown = new Set();
    for (const l of DESC_LANGS.filter((x) => x !== from)) {
      const result = window.SpecTranslate.translate(text, l);
      descInput(l).value = result.text;
      result.unknown.forEach((w) => unknown.add(w));
    }
    ed.descSource = from;
    setDescNote(unknown.size ? t('md.unknown', { words: [...unknown].join(', ') }) : t('md.translated'), unknown.size ? 'warn' : 'ok');
  }

  /** Тексты для сохранения; пустые языки заполняем сами, если словарь знает все слова */
  function collectDescriptions(ed) {
    const values = Object.fromEntries(DESC_LANGS.map((l) => [l, descInput(l).value.trim()]));
    const from = descSource(ed);
    if (from) {
      for (const l of DESC_LANGS.filter((x) => !values[x])) {
        const result = window.SpecTranslate.translate(values[from], l);
        if (!result.unknown.length) values[l] = result.text;
      }
    }
    return values;
  }

  function setModelStatus(text, kind = '') {
    const box = $('#md-status');
    box.textContent = text;
    box.className = `md-status${kind ? ` is-${kind}` : ''}`;
  }

  function openModel(name) {
    const m = (state.models || []).find((x) => x.model === name);
    if (!m) return;
    state.editing = {
      model: m.model, source: null, result: null, mode: 'cutout', removeWhite: true, info: null, spots: [],
      main: m.photo ? { src: m.photo, full: isPhotoFill(m.photo) } : null,
      gallery: (m.gallery || []).map((src) => ({ src, full: isPhotoFill(src) })),
      galleryChanged: false
    };
    $('#md-title').textContent = m.model;
    $('#md-type').textContent = TYPE_ONE[m.type] || '';
    const descriptions = m.descriptions || { en: m.description };
    document.querySelectorAll('[data-desc]').forEach((input) => { input.value = descriptions[input.dataset.desc] || ''; });
    setDescNote('');
    $('#md-file').value = '';
    $('#md-options').hidden = true;
    $('#md-gfile').value = '';
    showMain();
    renderGallery();
    setModelStatus('');
    $('#model-dialog').showModal();
  }

  async function choosePhoto(file) {
    const ed = state.editing;
    if (!ed || !file) return;
    setModelStatus(t('md.preparing'));
    try {
      ed.source = await decodeFile(file);
      ed.info = analyze(toCanvas(ed.source, 400));
      // Прозрачный или белый фон — техника целиком в рамке, иначе — фото на всю карточку
      ed.mode = ed.info.hasAlpha || ed.info.whiteCorners ? 'cutout' : 'photo';
      ed.removeWhite = true;
      ed.spots = [];
      $('#md-white').checked = true;
      $('#md-options').hidden = false;
      processPhoto();
      setModelStatus('');
    } catch {
      ed.source = null;
      setModelStatus(t('md.badFile'), 'error');
    }
  }

  /** Число не как в проверенных данных (бот назовёт его клиенту) — сервер отвечает spec_conflict, переспрашиваем */
  async function saveDescriptions(model, descriptions) {
    try {
      return await api('/models/description', { body: { model, descriptions } });
    } catch (err) {
      if (err.code !== 'spec_conflict') throw err;
      const { what, given, known } = err.data;
      if (!window.confirm(t(`md.spec.${what}`, { model, given, known }))) throw err;
      return api('/models/description', { body: { model, descriptions, sure: true } });
    }
  }

  async function saveModel() {
    const ed = state.editing;
    const m = (state.models || []).find((x) => x.model === ed?.model);
    if (!ed || !m) return;
    const button = $('#md-save');
    button.disabled = true;
    try {
      await uploadNewPhotos(ed);
      if (ed.result) {
        setModelStatus(t('md.uploadingMain'));
        const blob = await encode(ed.result, ed.mode);
        if (!blob) throw Object.assign(new Error(), { code: 'bad_image' });
        const data = await uploadImage(`/models/photo?model=${encodeURIComponent(ed.model)}`, blob);
        m.photo = data.photo;
        ed.main = { src: data.photo, full: ed.mode === 'photo' };
        ed.result = null;
      }
      if (ed.galleryChanged) {
        setModelStatus(t('md.savingOrder'));
        const data = await api('/models/gallery', { body: { model: ed.model, photo: ed.main?.src || '', gallery: ed.gallery.map((item) => item.src) } });
        m.photo = data.photo;
        m.gallery = data.gallery;
        ed.galleryChanged = false;
      }
      const descriptions = collectDescriptions(ed);
      const saved = m.descriptions || { en: m.description || '' };
      if (DESC_LANGS.some((l) => descriptions[l] !== (saved[l] || ''))) {
        setModelStatus(t('md.savingDesc'));
        const data = await saveDescriptions(ed.model, descriptions);
        m.descriptions = { ...saved, ...data.descriptions };
        m.description = m.descriptions.en;
      }
      setModelStatus(t('md.saved'), 'ok');
      render();
      loadModels();
      setTimeout(() => { if ($('#model-dialog').open && !state.editing?.result && !state.editing?.galleryChanged) $('#model-dialog').close(); }, 1200);
    } catch (err) {
      if (err.status === 401) { $('#model-dialog').close(); return showLogin('email'); }
      setModelStatus(ERRORS[err.code] || t('md.saveFailed'), 'error');
    } finally {
      button.disabled = false;
    }
  }

  function bindModelDialog() {
    const dialog = $('#model-dialog');
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog || event.target.closest('[data-close]')) return dialog.close();
      const mode = event.target.closest('[data-mode]');
      if (mode && state.editing?.source) {
        state.editing.mode = mode.dataset.mode;
        state.editing.spots = [];
        processPhoto();
      }
    });
    $('#md-file').addEventListener('change', (event) => choosePhoto(event.target.files[0]));
    $('#md-canvas').addEventListener('click', onPreviewTap);
    $('#md-spots-undo').addEventListener('click', undoSpot);
    $('#md-clean').addEventListener('click', cleanCurrentPhoto);
    $('#md-gfile').addEventListener('change', (event) => {
      const files = [...event.target.files];
      event.target.value = ''; // те же файлы можно будет выбрать ещё раз
      addGalleryFiles(files);
    });
    $('#md-ggrid').addEventListener('click', (event) => {
      const button = event.target.closest('[data-gmove], [data-gmain], [data-gdel]');
      if (button) galleryAction(button);
    });
    $('#md-translate').addEventListener('click', translateDescription);
    document.querySelectorAll('[data-desc]').forEach((input) => input.addEventListener('input', () => {
      if (state.editing) state.editing.descSource = input.dataset.desc;
    }));
    $('#md-white').addEventListener('change', (event) => {
      if (!state.editing) return;
      state.editing.removeWhite = event.target.checked;
      state.editing.spots = [];
      processPhoto();
    });
    $('#model-form').addEventListener('submit', (event) => {
      event.preventDefault();
      saveModel();
    });
    dialog.addEventListener('close', () => {
      for (const item of [state.editing?.main, ...(state.editing?.gallery || [])]) if (item?.preview) URL.revokeObjectURL(item.preview);
      state.editing = null;
    });
  }

  /* --------------------------------------------------------------- События */

  function bindApp() {
    document.addEventListener('click', (event) => {
      // Имя в шапке агента или инвестора — в свой кабинет
      const home = event.target.closest('[data-who-home]');
      if (home) {
        state.cabinetPreview = null;
        state.investorPreview = null;
        setTab(home.dataset.whoHome);
        return;
      }
      // Строка Аналитика под предупреждением «Обзора» и окна ⚠
      const anOpen = event.target.closest('[data-an-open]');
      if (anOpen) return analyst.openCard(Number(anOpen.dataset.anOpen), { title: anOpen.dataset.anTitle, detail: anOpen.dataset.anDetail });
      const anAct = event.target.closest('[data-an-openact]');
      if (anAct) return analyst.openAction(Number(anAct.dataset.anOpenact), { title: anAct.dataset.anTitle, detail: anAct.dataset.anDetail });
      const anUndo = event.target.closest('[data-an-ovundo]');
      if (anUndo) return analystUndo(Number(anUndo.dataset.anOvundo));
      // Бронь без госномера: выбрали машину в «Обзоре» или окне ⚠
      const noPlate = event.target.closest('[data-noplate]');
      if (noPlate) {
        const msg = noPlate.dataset.noplate;
        const own = [...document.querySelectorAll('[data-noplate-in]')].find((x) => x.dataset.noplateIn === msg && x.closest('.problem__pick') === noPlate.closest('.problem__pick'));
        return pickPlate(msg, noPlate.dataset.plate || own?.value || '');
      }
      const anTab = event.target.closest('[data-an-ovtab]');
      if (anTab) { document.getElementById('warn-dialog')?.close(); analyst.show(anTab.dataset.anOvtab); return setTab('analyst'); }
      // Калькулятор машины — в окне поверх любой вкладки
      if (carCalc.onClick(event)) return;
      // Карточки брони, аренды и сервиса — в «Парке», CRM, календаре и окне карточки
      if (deals.onClick(event)) return;
      if (state.tab === 'journal' && journal.onClick(event)) return;
      if (state.tab === 'access' && access.onClick(event)) return;
      if (state.tab === 'finance' && finance.onClick(event)) return;
      if (state.tab === 'bots' && bots.onClick(event)) return;
      if (state.tab === 'crm' && crm.onClick(event)) return;
      if (state.tab === 'marketing' && marketing.onClick(event)) return;
      if (state.tab === 'price' && priceTab().onClick(event)) return;
      if (state.tab === 'tickets' && tickets.onClick(event)) return;
      if (state.tab === 'team' && team.onClick(event)) return;
      if (state.tab === 'logistics' && logistics.onClick(event)) return;
      if (['factory', 'overview'].includes(state.tab) && factory.onClick(event)) return;
      if (state.tab === 'board' && tvBoard.onClick(event)) return;
      if (state.tab === 'pult' && pult.onClick(event)) return;
      if (state.tab === 'home' && myDay.onClick(event)) return;
      if (state.tab === 'analyst' && analyst.onClick(event)) return;
      if (state.tab === 'rules' && rules.onClick(event)) return;
      if (state.tab === 'scheme' && scheme.onClick(event)) return;
      if (state.tab === 'ops' && ops.onClick(event)) return;
      if (state.tab === 'service' && service.onClick(event)) return;
      if (state.tab === 'cabinet' && cabinet.onClick(event)) return;
      if (state.tab === 'invest' && investor.onClick(event)) return;
      if (state.tab === 'settings' && settings.onClick(event)) return;
      if (state.tab === 'docs' && docs.onClick(event)) return;
      if (event.target.closest('[data-more]')) {
        state.moreOpen = !state.moreOpen;
        return renderTabs();
      }
      const install = event.target.closest('[data-install]');
      if (install) return onInstall(install.dataset.install);
      const pushBtn = event.target.closest('[data-push]');
      if (pushBtn) return onPush(pushBtn.dataset.push);
      if (state.moreOpen && !event.target.closest('.tabs-more')) {
        state.moreOpen = false;
        renderTabs();
      }
      const langButton = event.target.closest('[data-lang]');
      if (langButton) return setLang(langButton.dataset.lang);
      const tab = event.target.closest('[data-tab]');
      if (tab) return setTab(tab.dataset.tab);
      const problem = event.target.closest('[data-problem]');
      if (problem) return goProblem(problem.dataset.problem, problem.dataset.q || '', problem.dataset.deal, problem.dataset.doc, problem.dataset.job);
      const pcat = event.target.closest('[data-pcat]');
      if (pcat) {
        state.problemCat = pcat.dataset.pcat;
        return render();
      }
      const pmore = event.target.closest('[data-pmore]');
      if (pmore) {
        const c = pmore.dataset.pmore;
        if (state.openCats.has(c)) state.openCats.delete(c);
        else state.openCats.add(c);
        return render();
      }
      const goto = event.target.closest('[data-goto]');
      if (goto) {
        state.reqFilter = 'new';
        // Сразу в нужный раздел «Настроек» или «📚 Правил» (data-goto-sec)
        if (goto.dataset.gotoSet) settings.show(goto.dataset.gotoSet);
        if (goto.dataset.gotoSec) rules.setSection(goto.dataset.gotoSec);
        return setTab(goto.dataset.goto);
      }
      if (parkOwners.onClick(event.target)) return;
      const chip = event.target.closest('[data-filter]');
      if (chip) {
        state.filters[chip.dataset.filter] = chip.dataset.value;
        return render();
      }
      // Календарь: «Сегодня», свои даты
      // ◀ ▶ (строка дат и у «Сегодня») — на неделю внутри показанного окна; «Сегодня» в шапке — к сегодняшнему дню
      const calStep = event.target.closest('[data-cal-step]');
      if (calStep) {
        const cal = $('#view .cal');
        if (cal) cal.scrollBy({ left: Number(calStep.dataset.calStep) * 7 * Number(cal.dataset.dayW || 0), behavior: calBehavior() });
        return;
      }
      const calNow = event.target.closest('[data-cal-now]');
      if (calNow) {
        const cal = $('#view .cal');
        const nowX = Number(cal ? cal.dataset.nowX : -1);
        if (cal && nowX >= 0) { cal.scrollTo({ left: nowX, behavior: calBehavior() }); return; }
      }
      // «Сегодня» — вид по умолчанию; «Вся история» — с самой ранней записи (открывается на сегодня)
      const calAll = event.target.closest('[data-cal-all]');
      if (calNow || calAll || event.target.closest('[data-cal-today]')) {
        state.calStart = null;
        state.calDays = null;
        state.calAll = Boolean(calAll);
        state.calCustom = false;
        state.calShownKey = null;
        return render();
      }
      if (event.target.closest('[data-cal-custom]')) {
        state.calCustom = !state.calCustom;
        state.calBad = false;
        return render();
      }
      if (event.target.closest('[data-cal-apply]')) {
        const from = $('#view [data-cal-from]')?.value || '';
        const to = $('#view [data-cal-to]')?.value || '';
        const a = Date.parse(`${from}T00:00:00+07:00`);
        const n = Math.round((Date.parse(`${to}T00:00:00+07:00`) - a) / DAY_MS) + 1;
        state.calBad = !(Number.isFinite(n) && n >= 1 && n <= CAL_MAX_DAYS);
        if (!state.calBad) {
          state.calStart = a === bangkokDayStart() ? null : from;
          state.calDays = n;
          state.calAll = false;
        }
        return render();
      }
      // Календарь: строка техники — её карточка в «Парке»
      const calCar = state.tab === 'calendar' && can('fleet.view') ? event.target.closest('[data-cal-car]') : null;
      // Полоса аренды или брони — её карточка; строка техники — карточка техники
      if (calCar?.dataset.calSeg) {
        const [vehicleId, kind, from, to] = calCar.dataset.calSeg.split('|');
        deals.openAt(Number(vehicleId), kind, from, to).then((ok) => { if (!ok) openVehicle(calCar.dataset.calCar); });
        return undefined;
      }
      if (calCar) return openVehicle(calCar.dataset.calCar);
      // Пустое место в строке техники — меню «Бронь с …» / «Выдать сейчас» для этой техники и дня
      const calEmpty = state.tab === 'calendar' ? event.target.closest('[data-cal-empty]') : null;
      if (calEmpty && !event.target.closest('.bar')) { calNewMenu(calEmpty, event); return undefined; }
      const calNew = event.target.closest('[data-cal-new]');
      if (calNew) {
        const [kind, vehicleId, day] = calNew.dataset.calNew.split('|');
        closeCalMenu();
        if (kind === 'booking') op.openBooking({ vehicleId: Number(vehicleId), bookFrom: day });
        else newContract({ vehicleId: Number(vehicleId), from: `${day}T${bangkokHm()}` });
        return undefined;
      }
      const reqArchive = event.target.closest('[data-req-archive]');
      const reqDelete = event.target.closest('[data-req-delete]');
      if (reqArchive || reqDelete) {
        const id = Number((reqArchive || reqDelete).dataset.reqArchive || (reqArchive || reqDelete).dataset.reqDelete);
        if (reqDelete && !window.confirm(t('req.deleteConfirm', { id }))) return undefined;
        const body = reqDelete ? { id } : { id, archived: reqArchive.dataset.on === '1' };
        api(reqDelete ? '/requests/delete' : '/requests/archive', { body })
          .then(() => { state.reqMsg = null; return loadData(); })
          .catch(() => { state.reqMsg = t('req.actionFailed'); render(); });
        return undefined;
      }
      // Сделка: кнопки карточки, доска, окна подтверждения
      if (reqcrm.onClick(event)) return undefined;
      const rqView = event.target.closest('[data-rq-view]');
      if (rqView) {
        state.reqView = rqView.dataset.rqView === 'board' ? 'board' : 'list';
        try { localStorage.setItem('jr_req_view2', state.reqView); } catch { /* хранилище недоступно */ }
        return render();
      }
      if (event.target.closest('[data-rq-mine]')) { state.reqMine = !state.reqMine; return render(); }
      const rqType = event.target.closest('[data-rq-type]');
      if (rqType) { state.reqType = rqType.dataset.rqType; return render(); }
      const chatReq = event.target.closest('[data-req-chat]');
      if (chatReq) { bots.openChat({ request: Number(chatReq.dataset.reqChat) }); return undefined; }
      const take = event.target.closest('[data-req-take]');
      if (take) { take.disabled = true; reqWork('take', Number(take.dataset.reqTake)); return undefined; }
      const decline = event.target.closest('[data-req-decline]');
      if (decline) { decline.disabled = true; reqWork('decline', Number(decline.dataset.reqDecline)); return undefined; }
      const release = event.target.closest('[data-req-release]');
      if (release) {
        if (!window.confirm(t('req.releaseConfirm', { id: release.dataset.reqRelease }))) return undefined;
        release.disabled = true;
        reqWork('release', Number(release.dataset.reqRelease));
        return undefined;
      }
      const comment = event.target.closest('[data-req-comment]');
      if (comment) {
        state.reqComment = Number(comment.dataset.reqComment);
        render();
        document.querySelector(`[data-req-note-form="${state.reqComment}"] textarea`)?.focus();
        return undefined;
      }
      if (event.target.closest('[data-req-comment-cancel]')) { state.reqComment = null; return render(); }
      const merge = event.target.closest('[data-req-merge]');
      if (merge) { openMerge(Number(merge.dataset.reqMerge)); return undefined; }
      const mergeDo = event.target.closest('[data-req-merge-do]');
      if (mergeDo) { compareMerge(Number(mergeDo.dataset.reqMergeDo), Number(mergeDo.dataset.other)); return undefined; }
      const mergeYes = event.target.closest('[data-req-merge-yes]');
      if (mergeYes) { mergeYes.disabled = true; doMerge(Number(mergeYes.dataset.reqMergeYes), Number(mergeYes.dataset.other)); return undefined; }
      if (event.target.closest('[data-req-merge-back]')) { state.reqMerge = { ...state.reqMerge, pair: null }; return render(); }
      const split = event.target.closest('[data-req-split]');
      if (split) { doSplit(Number(split.dataset.reqSplit), Number(split.dataset.on)); return undefined; }
      if (event.target.closest('[data-req-merge-cancel]')) { state.reqMerge = null; return render(); }
      const direct = event.target.closest('[data-req-direct]');
      if (direct) {
        state.reqDirect = Number(direct.dataset.reqDirect);
        render();
        document.querySelector(`[data-req-direct-form="${state.reqDirect}"] select`)?.focus();
        return undefined;
      }
      if (event.target.closest('[data-req-direct-cancel]')) { state.reqDirect = null; return render(); }
      const hand = event.target.closest('[data-req-hand]');
      if (hand) {
        state.reqHand = Number(hand.dataset.reqHand);
        state.reqWorkMsg = null;
        render();
        document.querySelector(`[data-req-hand-form="${state.reqHand}"] select`)?.focus();
        return undefined;
      }
      if (event.target.closest('[data-req-hand-cancel]')) { state.reqHand = null; return render(); }
      const directOff = event.target.closest('[data-req-direct-off]');
      if (directOff) {
        directOff.disabled = true;
        reqWork('direct', Number(directOff.dataset.reqDirectOff), { off: true });
        return undefined;
      }
      const req = event.target.closest('[data-req]');
      if (req) {
        state.reqFilter = req.dataset.req;
        return render();
      }
      const edit = event.target.closest('[data-edit-model]');
      if (edit) return openModel(edit.dataset.editModel);
      const calcBtn = event.target.closest('[data-car-calc]');
      if (calcBtn) {
        const car = state.fleet?.cars?.find((c) => String(c.id) === calcBtn.dataset.carCalc);
        if (car) openCarCalc(car);
        return undefined;
      }
      if (state.tab === 'fleet' && vehicles.onClick(event)) return;
      // Формы, поля, кнопки и раскрывающиеся блоки (история, оплаты, архив фото, «Сейчас и впереди»)
      // внутри карточки машины не сворачивают её
      if (event.target.closest('.vh-actions, .car details, .car form, .car input, .car select, .car textarea, .car label, .car button, .vh-plan, .dl-sec, .vh-an')) return;
      const car = event.target.closest('[data-car]');
      if (car && !event.target.closest('a')) {
        const id = Number(car.dataset.car);
        if (state.expanded.has(id)) state.expanded.delete(id);
        else state.expanded.add(id);
        return render();
      }
    });

    document.addEventListener('change', (event) => {
      if (carCalc.onChange(event)) return;
      if (state.tab === 'journal') journal.onChange(event);
      if (state.tab === 'access') access.onChange(event);
      if (state.tab === 'finance') finance.onChange(event);
      if (state.tab === 'crm') crm.onChange(event);
      if (state.tab === 'price') priceTab().onChange(event);
      if (state.tab === 'tickets') tickets.onChange(event);
      if (state.tab === 'bots') bots.onChange(event);
      if (state.tab === 'team') team.onChange(event);
      if (state.tab === 'cabinet') cabinet.onChange(event);
      if (state.tab === 'marketing') marketing.onChange(event);
      if (state.tab === 'docs') docs.onChange(event);
      if (state.tab === 'ops') ops.onChange(event);
      vehicles.onChange(event);
    });
    // Ctrl+V скриншота на вкладке «Ошибки и предложения»
    document.addEventListener('paste', (event) => {
      if (state.tab === 'tickets') tickets.onPaste(event);
    });
    // Ссылка вида …/#journal или кнопки «назад/вперёд» — открыть эту вкладку
    window.addEventListener('hashchange', () => {
      const id = location.hash.slice(1);
      if (state.user && id !== state.tab && tabs().some((tab) => tab.id === id)) setTab(id, { replace: true });
    });
    setInterval(() => { if (state.tab === 'journal') journal.tick(); if (state.tab === 'settings' && !document.hidden) settings.tick(); if (state.tab === 'finance') finance.tick(); }, 5000);
    document.addEventListener('input', (event) => {
      if (carCalc.onInput(event)) return;
      if (state.tab === 'journal' && journal.onInput(event)) return;
      if (state.tab === 'crm' && crm.onInput(event)) return;
      if (state.tab === 'bots' && bots.onInput(event)) return;
      if (state.tab === 'team' && team.onInput(event)) return;
      if (state.tab === 'price' && priceTab().onInput(event)) return;
      if (state.tab === 'finance' && finance.onInput(event)) return;
      if (state.tab === 'tickets' && tickets.onInput(event)) return;
      if (state.tab === 'cabinet' && cabinet.onInput(event)) return;
      if (state.tab === 'docs' && docs.onInput(event)) return;
      if (state.tab === 'ops' && ops.onInput(event)) return;
      if (state.tab === 'requests' && reqcrm.onInput(event)) return;
      if (state.tab === 'marketing' && marketing.onInput(event)) return;
      if (!event.target.matches('[data-search]')) return;
      state.filters.q = event.target.value;
      const caret = event.target.selectionStart;
      render();
      const input = document.querySelector('[data-search]');
      input.focus();
      input.setSelectionRange(caret, caret);
    });

    $('#bell').addEventListener('click', openBell);
    $('#warn').addEventListener('click', openWarn);
    $('#refresh').addEventListener('click', () => {
      loadData();
      if (state.tab === 'site') loadModels();
      if (state.tab === 'server') loadServer();
      if (state.tab === 'scheme') scheme.load();
      if (state.tab === 'bots' && bots.view() === 'dialogs') dialogs.load();
      if (state.tab === 'journal') journal.load();
      if (state.tab === 'factory') factory.load(true);
      if (state.tab === 'board') tvBoard.load();
      if (state.tab === 'pult') pult.load();
    });
    document.addEventListener('submit', (event) => {
      if (reqcrm.onSubmit(event)) return;
      if (state.tab === 'factory' && factory.onSubmit(event)) return;
      if (state.tab === 'pult' && pult.onSubmit(event)) return;
      const noteForm = event.target.closest?.('[data-req-note-form]');
      if (noteForm) {
        event.preventDefault();
        const text = noteForm.elements.text.value.trim();
        if (text) { noteForm.querySelector('button[type=submit]').disabled = true; reqWork('comment', Number(noteForm.dataset.reqNoteForm), { text }); }
        return;
      }
      const mergeF = event.target.closest?.('[data-req-merge-form]');
      if (mergeF) {
        event.preventDefault();
        compareMerge(Number(mergeF.dataset.reqMergeForm), Number(String(mergeF.elements.other.value).replace(/\D/g, '')));
        return;
      }
      const handF = event.target.closest?.('[data-req-hand-form]');
      if (handF) {
        event.preventDefault();
        const to = handF.elements.to.value;
        if (!to) return;
        handF.querySelector('button[type=submit]').disabled = true;
        reqWork('handover', Number(handF.dataset.reqHandForm), { to: /^\d+$/.test(to) ? Number(to) : to, comment: handF.elements.comment.value.trim(), tell: handF.elements.tell ? handF.elements.tell.checked : false });
        return;
      }
      const directForm = event.target.closest?.('[data-req-direct-form]');
      if (directForm) {
        event.preventDefault();
        directForm.querySelector('button[type=submit]').disabled = true;
        reqWork('direct', Number(directForm.dataset.reqDirectForm), { channel: directForm.elements.channel.value, contact: directForm.elements.contact.value.trim() });
        return;
      }
      if (state.tab === 'journal' && journal.onSubmit(event)) return;
      if (state.tab === 'access' && access.onSubmit(event)) return;
      if (state.tab === 'finance' && finance.onSubmit(event)) return;
      if (state.tab === 'bots' && bots.onSubmit(event)) return;
      if (state.tab === 'crm' && crm.onSubmit(event)) return;
      if (state.tab === 'marketing' && marketing.onSubmit(event)) return;
      if (state.tab === 'price' && priceTab().onSubmit(event)) return;
      if (state.tab === 'tickets' && tickets.onSubmit(event)) return;
      if (state.tab === 'team' && team.onSubmit(event)) return;
      if (state.tab === 'rules' && rules.onSubmit(event)) return;
      if (state.tab === 'cabinet' && cabinet.onSubmit(event)) return;
      if (state.tab === 'invest' && investor.onSubmit(event)) return;
      if (state.tab === 'settings' && settings.onSubmit(event)) return;
      if (state.tab === 'docs' && docs.onSubmit(event)) return;
      // Окно карточки техники («Парк»)
      if (vehicles.onSubmit(event)) return;
      if (event.target.id !== 'srv-settings') return;
      event.preventDefault();
      saveServerSettings(event.target);
    });
    bindModelDialog();
    bindDrafts();
    $('#logout').addEventListener('click', async () => {
      await dropPush();
      await api('/logout', { method: 'POST' }).catch(() => {});
      // Черновики форм остаются только у вошедшего сотрудника
      dropAllDrafts();
      state.user = null;
      renderOpButton();
      state.fleet = null;
      state.server = null;
      stopServerPolling();
      showLogin('email');
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && state.user) loadData(); });
  }

  /* ----------------------------------------------------------------- Старт */

  async function init() {
    // Нужен, чтобы телефон предлагал установить портал как приложение
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    applyStatic();
    bindLogin();
    bindApp();
    try {
      const data = await api('/me');
      clearPending();
      state.user = data.user;
      startApp();
    } catch {
      state.loginEmail = pendingEmail();
      // Файлы cookie в браузере запрещены — без них вход не сохранится: объясняем сразу
      showLogin(state.loginEmail ? 'code' : 'email', navigator.cookieEnabled === false ? t('login.cookieLost') : '');
    }
  }

  init();
})();
