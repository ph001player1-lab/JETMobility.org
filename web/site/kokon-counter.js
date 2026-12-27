/*
 * Счётчик посещений для kokoncar.com (сайт на Wix) → «Маркетинг» → блок «🌐 kokoncar.com».
 * В Wix: «Настройки» → «Свой код» (Custom code) → одна строка на всех страницах,
 * в конце body, «Загружать один раз»:
 *   <script src="https://jetmobility.org/kokon-counter.js" async></script>
 * Шлёт на наш сервер (POST /api/public/hit, publicApi.js): открытую страницу и откуда
 * пришли (только у первой страницы визита), нажатия WhatsApp / Telegram / телефон / почта.
 * Без cookie и без данных человека: сервер считает посетителя по хешу дня, адреса и
 * браузера, как журнал jetmobility.org. Кнопкам WhatsApp и Telegram без метки сайта ставит
 * метку в момент нажатия: иначе бот не знает, что клиент пришёл с kokoncar.com. Страницы Wix меняются без перезагрузки —
 * следим за history.pushState. Любая ошибка здесь сайту не мешает.
 */
(function () {
  'use strict';
  var URL_HIT = 'https://jetmobility.org/api/public/hit';
  try {
    if (!/(^|\.)kokoncar\.com$/i.test(location.hostname)) return;
  } catch (e) { return; }

  function send(data) {
    try {
      var body = JSON.stringify(data);
      if (navigator.sendBeacon && navigator.sendBeacon(URL_HIT, body)) return;
      if (window.fetch) fetch(URL_HIT, { method: 'POST', body: body, keepalive: true, mode: 'no-cors', credentials: 'omit' }).catch(function () {});
    } catch (e) { /* счётчик не важнее сайта */ }
  }

  // Первая страница визита: только у неё считаем источник (referrer, utm, fbclid, gclid)
  var first = true;
  try {
    if (sessionStorage.getItem('kc_visit')) first = false;
    else sessionStorage.setItem('kc_visit', '1');
  } catch (e) { /* приватный режим — считаем каждую загрузку первой */ }

  var lastPath = null;
  function view() {
    var path = location.pathname;
    if (path === lastPath) return;
    var isFirst = first && lastPath === null;
    lastPath = path;
    send({ e: 'view', p: path, r: isFirst ? document.referrer : '', q: isFirst ? location.search : '', f: isFirst ? 1 : 0 });
  }

  function later() { setTimeout(view, 0); }
  try {
    var push = history.pushState;
    history.pushState = function () { var out = push.apply(this, arguments); later(); return out; };
    var replace = history.replaceState;
    history.replaceState = function () { var out = replace.apply(this, arguments); later(); return out; };
    window.addEventListener('popstate', later);
  } catch (e) { /* без смены страниц внутри сайта считаем только первую */ }

  function targetOf(href) {
    if (/^(https?:)?\/\/(wa\.me|api\.whatsapp\.com|chat\.whatsapp\.com|web\.whatsapp\.com)\b/i.test(href) || /^whatsapp:/i.test(href)) return 'wa';
    if (/^(https?:)?\/\/(t\.me|telegram\.me)\b/i.test(href) || /^tg:/i.test(href)) return 'tg';
    if (/^tel:/i.test(href)) return 'tel';
    if (/^mailto:/i.test(href)) return 'mail';
    return null;
  }
  // Метка сайта на кнопке, где её забыли поставить в Wix. Ссылки с меткой не трогаем
  function tag(a) {
    try {
      var href = a.getAttribute('href') || '';
      if (/^(https?:)?\/\/(t\.me|telegram\.me)\/[a-z0-9_]*bot\/?$/i.test(href)) a.setAttribute('href', href.replace(/\/$/, '') + '?start=ref_kokoncar');
      else if (/^(https?:)?\/\/(wa\.me\/\+?\d|api\.whatsapp\.com\/send\/?\?(.*&)?phone=)/i.test(href) && !/ref(%3A|:)|code(%3A|:)/i.test(href)) {
        var u = new URL(href, location.href);
        var text = (u.searchParams.get('text') || "Hello! I'd like to rent a vehicle.") + ' [ref:kokoncar]';
        u.searchParams.delete('text');
        a.setAttribute('href', u.toString() + (u.search ? '&' : '?') + 'text=' + encodeURIComponent(text));
      }
    } catch (e) { /* кнопка работает и без метки */ }
  }
  function onDown(ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
    if (a) tag(a);
  }
  function onClick(ev) {
    try {
      var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
      if (!a) return;
      tag(a);
      var t = targetOf(a.getAttribute('href') || '');
      if (t) send({ e: 'click', t: t, p: location.pathname });
    } catch (e) { /* ничего */ }
  }
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('auxclick', onClick, true);

  view();
}());
