/*
 * Язык портала и словари. Язык: выбранный раньше → язык браузера → английский.
 * Грузим только нужное (раньше все языки шли одним файлом):
 *   i18n.en.js   — английский, всегда: запасной текст, если в другом языке ключа нет;
 *   i18n.<язык>.js — тексты портала на выбранном языке;
 *   tr.<язык>.js — перевод разделов, написанных по-русски («Финансы», «Настройки»,
 *                  «Маркетинг», CRM, «Игра»); для русского не нужен.
 * Бирманский (i18n.my.js) в архиве: в переключателе его нет, файл не грузится.
 * Здесь же trRu('русский текст') → текст на языке портала.
 * После правки любого словаря поднять версию lang.js?v=… в index.html — словари
 * грузятся с той же версией.
 */
(function () {
  'use strict';

  const KEY = 'jr_staff_lang';
  const LANGS = ['en', 'ru', 'th'];
  // Даты и числа — на языке портала (тайский — с обычным годом, не буддийским)
  const LOCALES = { en: 'en-GB', ru: 'ru-RU', th: 'th-TH-u-ca-gregory' };
  const self = document.currentScript;
  const version = (/[?&]v=([^&#]+)/.exec((self && self.src) || '') || [])[1];
  const url = (name) => `${name}.js${version ? `?v=${version}` : ''}`;

  function detect() {
    try {
      const saved = localStorage.getItem(KEY);
      if (LANGS.includes(saved)) return saved;
    } catch { /* хранилище недоступно */ }
    for (const code of navigator.languages || [navigator.language || '']) {
      const short = String(code).toLowerCase().slice(0, 2);
      if (LANGS.includes(short)) return short;
    }
    return 'en';
  }

  /** Файлы словарей для языка (без .js) */
  const filesFor = (code) => ['i18n.en', code !== 'en' && `i18n.${code}`, code !== 'ru' && `tr.${code}`].filter(Boolean);
  const loaded = (name) => {
    const [kind, code] = name.split('.');
    return Boolean((kind === 'tr' ? window.STAFF_TR : window.STAFF_I18N)[code]);
  };

  /** Язык для trRu, дат и чисел в разделах */
  function use(code) {
    window.STAFF_LANG = code;
    window.STAFF_LOCALE = LOCALES[code];
  }
  window.STAFF_USE_LANG = use;

  window.STAFF_LANGS = LANGS;
  window.STAFF_I18N = window.STAFF_I18N || {};
  window.STAFF_TR = window.STAFF_TR || {};
  use(detect());

  // Словари — обычными <script> сразу за этим: следующие скрипты страницы
  // (staff.js и разделы) запустятся, когда словари уже загружены
  filesFor(window.STAFF_LANG).forEach((name) => document.write(`<script src="${url(name)}"></script>`));

  /**
   * Догрузить словари языка (смена языка на экране входа, без перезагрузки).
   * done(true) — готово (переключает staff.js через STAFF_USE_LANG), done(false) — не загрузилось.
   */
  window.STAFF_LOAD_LANG = function loadLang(code, done) {
    if (!LANGS.includes(code)) { done(false); return; }
    const missing = filesFor(code).filter((name) => !loaded(name));
    let left = missing.length;
    let failed = false;
    const finish = () => done(!failed);
    if (!left) { finish(); return; }
    missing.forEach((name) => {
      const s = document.createElement('script');
      s.src = url(name);
      s.onload = () => { left -= 1; if (!left) finish(); };
      s.onerror = () => { failed = true; left -= 1; if (!left) finish(); };
      document.head.appendChild(s);
    });
  };

  /** trRu('Касса на начало дня') → 'Opening cash of the day' (на английском); {name} — подстановка */
  window.trRu = function trRu(ru, params) {
    const lang = window.STAFF_LANG;
    const dict = window.STAFF_TR[lang];
    let text = lang === 'ru' || !dict || dict[ru] === undefined ? ru : dict[ru];
    if (params) text = String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m));
    return text;
  };
})();
