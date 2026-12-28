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
 *
 * Вторая часть файла – внешний вид карточек и подписи на русском и китайском (#676): она здесь, потому что эта строка
 * уже стоит на всех страницах, и новых прав или кода в Wix не нужно.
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

/*
 * Вид kokoncar.com: ровные карточки и подписи на языке страницы (#676).
 * Рамка фото в карточке Wix берёт пропорции самого снимка, поэтому кнопки в ряду стояли на разной высоте. Здесь рамка у
 * всех одна, новые фото тоже встают ровно. Подписи («See more», «from», «h.p.») Wix в списках не переводит. Числа не
 * меняем и нигде не храним: цену показывает Wix, мы переводим только слова вокруг неё. Слова на рисунке главной – тоже (#691).
 * Заголовок заменяем, только если на его месте стоит известный неверный текст: исправят в Wix – останется их вариант.
 */
(function () {
  'use strict';
  try {
    if (!/(^|\.)kokoncar\.com$/i.test(location.hostname)) return;
  } catch (e) { return; }

  // Блоки с фото: страницы машин, скутеров и мотоциклов; три ленты на главной
  var LISTS = ['comp-lonkcntu1', 'comp-lonso2qo1', 'comp-lniwmeth1'];
  var RIBBONS = ['comp-mxx34o2z', 'comp-mxx7heyi', 'comp-mxx5uvv1'];
  var MORE = { ru: 'Подробнее', zh: '查看详情' };

  function frame(ids) {
    var box = [], img = [];
    for (var i = 0; i < ids.length; i++) {
      box.push('[id^="' + ids[i] + '__"]');
      img.push('[id^="' + ids[i] + '__"] wow-image', '[id^="' + ids[i] + '__"] img');
    }
    return box.join(',') + '{aspect-ratio:1.46/1!important}' + img.join(',') + '{height:100%!important}';
  }
  function css() {
    // На телефоне страницы идут в одну колонку, там выравнивать нечего; ленты на главной – в ряд и там
    var out = frame(RIBBONS) + '@media(min-width:751px){' + frame(LISTS) + '}';
    // Кнопку закрываем переводом сразу: сам текст можно менять только после того, как Wix оживит страницу
    for (var l in MORE) {
      out += 'html[lang="' + l + '"] [aria-label="See more"] .wixui-button__label{font-size:0!important}'
        + 'html[lang="' + l + '"] [aria-label="See more"] .wixui-button__label::after{content:"' + MORE[l] + '";font-size:14px}';
    }
    return out;
  }

  // Целая подпись → перевод
  var WORDS = {
    ru: { 'Not available': 'Нет в наличии', 'HYBRID': 'Гибрид', 'Make a route': 'Построить маршрут',
      '1 day': '1 день', '3 days': '3 дня', '7 days': '7 дней', '14 days': '14 дней', '30 days': '30 дней',
      '1.5L petrol': 'Бензин 1,5 л', '2.0L bi-turbo diesel': 'Дизель 2,0 л битурбо' },
    zh: { 'Not available': '暂无现车', 'HYBRID': '混合动力', 'Make a route': '查看路线',
      '1 day': '1天', '3 days': '3天', '7 days': '7天', '14 days': '14天', '30 days': '30天',
      '1.5L petrol': '1.5升汽油', '2.0L bi-turbo diesel': '2.0升双涡轮柴油',
      'Contact us': '联系我们', 'First name': '您的姓名', 'Phone': '电话', 'Email': '电子邮箱', 'Message': '留言', 'Submit': '提交' }
  };
  // Слова рядом с числом
  var UNITS = {
    ru: [[/^from (?=[\d.,]+฿$)/, 'от '], [/^([\d.,]+฿)\/(?:per )?day$/, '$1/день'], [/^(\d+) ?h\.?p\.?$/, '$1 л. с.'],
      [/^Electric, (\d+) ?hp$/, 'Электро, $1 л. с.'], [/^(\d+) ?cm³$/, '$1 см³']],
    zh: [[/^from ([\d.,]+฿)$/, '$1起'], [/^([\d.,]+฿)\/(?:per )?day$/, '$1/天'], [/^(\d+) ?h\.?p\.?$/, '$1马力'],
      [/^Electric, (\d+) ?hp$/, '纯电，$1马力'], [/^(\d+) ?cm³$/, '$1毫升'], [/^(\d+)\.(\d{3}฿.*)$/, '$1,$2']]
  };
  // Неверные заголовки: номер блока, что там стоит сейчас (без пробелов), что должно быть
  var RIDERS = '各种摩托车初学者,中间和高级骑手';
  var ANY = '适合所有场合的各种摩托车';
  var HEADS = {
    ru: [['comp-lniwmexd3', 'Широкийвыбормотоциклов для новички,середина и продвинутые гонщики', 'Широкий выбор мотоциклов для новичков, любителей и опытных водителей']],
    zh: [['comp-lonkcnzi', '摩托车', '汽车'], ['comp-lonkcnzl1', RIDERS, '多种级别的汽车，满足不同出行需求'],
      ['comp-lonso2vl', '摩托车', '踏板车'], ['comp-lonso2vp', RIDERS, '多款踏板车，新手和有经验的骑手都合适'],
      ['comp-lniwmexd3', RIDERS, '多款摩托车，适合新手、进阶和资深骑手'],
      ['comp-lom9wozy', '摩托车', '汽车'], ['comp-lom9wp01', ANY, '适合各种出行需要的汽车'],
      ['comp-lombw8pw1', '摩托车', '踏板车'], ['comp-lombw8pz', ANY, '适合各种出行需要的踏板车'],
      ['comp-lmzqba82', '查看自行车', '查看摩托车'], ['comp-lo29jir3', '查看自行车', '查看摩托车'],
      ['comp-lol2nqy5', '查看汽车', '查看踏板车'], ['comp-ln8ji3pe', '查看自行车', '查看踏板车']]
  };

  // Рисунок на главной: слова в нём – контуры, а не текст, поэтому Wix их не переводит, и в одном опечатка («Insuarance»).
  // Контур узнаём по началу его линии: поставят другой рисунок – он останется каким есть. Дальше – где стоит слово
  // и само слово по языкам, до двух строк
  var PICTURE = 'comp-lmywt66d';
  var SIGNS = [
    { d: 'M25.227 87.546V105', x: 146, y: 105, end: true, en: ['Insurance'], ru: ['Страховка'], zh: ['保险'] },
    { d: 'M554.114 105V87.546', x: 553, y: 105, en: ['Help on the', 'road'], ru: ['Помощь', 'на дороге'], zh: ['道路救援'] },
    { d: 'M2.114 493v-17.455', x: 146, y: 493, end: true, en: ['Fast delivery'], ru: ['Быстрая', 'доставка'], zh: ['快速送车'] },
    { d: 'M563.659 479.909', x: 553, y: 493, en: ['Service 24/7'], ru: ['Поддержка', '24/7'], zh: ['24小时服务'] }
  ];
  function sign(svg, lang) {
    var old = svg.querySelector('.kokon-signs');
    if (old && old.getAttribute('lang') === lang) return;
    if (old) old.parentNode.removeChild(old);
    var NS = 'http://www.w3.org/2000/svg', g = document.createElementNS(NS, 'g'), hide = [];
    g.setAttribute('class', 'kokon-signs');
    g.setAttribute('lang', lang);
    g.setAttribute('fill', '#969895');
    g.setAttribute('font-size', '24');
    g.setAttribute('font-family', 'wf_bfdf700093d54e959dae6ed47,orig_inter_regular,Inter,Arial,sans-serif');
    for (var i = 0; i < SIGNS.length; i++) {
      var s = SIGNS[i], path = svg.querySelector('path[d^="' + s.d + '"]');
      if (!path) continue;
      hide.push(path);
      for (var j = 0; j < s[lang].length; j++) {
        var t = document.createElementNS(NS, 'text');
        t.setAttribute('x', s.x);
        t.setAttribute('y', s.y + 29 * j);
        if (s.end) t.setAttribute('text-anchor', 'end');
        t.textContent = s[lang][j];
        g.appendChild(t);
      }
    }
    if (!hide.length) return;
    svg.appendChild(g);
    // Старое слово убираем, только когда новое уже стоит
    for (i = 0; i < hide.length; i++) hide[i].style.display = 'none';
  }

  var started = Date.now();
  // Wix «оживляет» готовую страницу и сверяет тексты кнопок со своими: поменять раньше – перерисует всё заново
  function ready(el) {
    if (el.closest('.wixui-rich-text')) return true; // эти тексты Wix не сверяет
    // Не дождались – меняем всё равно. Срок с запасом: на медленном интернете Wix оживает и через 20 секунд, а правка
    // раньше него заставляет страницу мигнуть
    if (Date.now() - started > 60000) return true;
    for (var e = el, i = 0; e && i < 4; e = e.parentElement, i++) {
      for (var k in e) if (k.lastIndexOf('__react', 0) === 0) return true;
    }
    return false;
  }
  var tight = function (s) { return s.replace(/[\s\u200b]+/g, ''); };
  function texts(root) {
    var out = [], w = document.createTreeWalker(root, 4 /* только тексты */), n;
    while ((n = w.nextNode())) out.push(n);
    return out;
  }

  function translate(t, lang) {
    if (/^What['’]sApp$/.test(t)) return 'WhatsApp';
    if (t === 'See more') return MORE[lang] || t;
    if (!WORDS[lang]) return t;
    if (Object.prototype.hasOwnProperty.call(WORDS[lang], t)) return WORDS[lang][t];
    for (var i = 0; i < UNITS[lang].length; i++) t = t.replace(UNITS[lang][i][0], UNITS[lang][i][1]);
    return t;
  }

  var again = null;
  function look() {
    again = null;
    var lang = String(document.documentElement.lang || '').slice(0, 2).toLowerCase();
    var wait = false, i, j;
    var heads = HEADS[lang] || [];
    for (i = 0; i < heads.length; i++) {
      var el = document.getElementById(heads[i][0]);
      if (!el || tight(el.textContent) !== tight(heads[i][1])) continue;
      if (!ready(el)) { wait = true; continue; }
      var parts = texts(el), done = false;
      for (j = 0; j < parts.length; j++) { if (!tight(parts[j].data)) continue; parts[j].data = done ? '' : heads[i][2]; done = true; }
    }
    var all = texts(document.body);
    for (i = 0; i < all.length; i++) {
      var n = all[i], raw = n.data;
      if (raw.length > 60 || !n.parentElement || /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA)$/i.test(n.parentElement.tagName)) continue;
      var t = raw.replace(/[\s\u200b]+/g, ' ').trim();
      var to = t && translate(t, lang);
      if (!to || to === t) continue;
      if (!ready(n.parentElement)) { wait = true; continue; }
      n.data = to;
      var btn = n.parentElement.closest('[aria-label]');
      if (btn && btn.getAttribute('aria-label') === t) btn.setAttribute('aria-label', to);
    }
    var svg = document.querySelector('#' + PICTURE + ' svg');
    if (svg && SIGNS[0][lang]) { if (ready(svg)) sign(svg, lang); else wait = true; }
    if (wait) plan(400);
  }
  function plan(ms) { if (!again) again = setTimeout(function () { try { look(); } catch (e) { /* подпись не важнее сайта */ } }, ms); }

  try {
    var style = document.createElement('style');
    style.id = 'kokon-look';
    style.textContent = css();
    document.head.appendChild(style);
    look();
    // Карточки ниже по странице и соседние страницы Wix дорисовывает без перезагрузки
    new MutationObserver(function () { plan(150); }).observe(document.body, { childList: true, subtree: true, characterData: true });
  } catch (e) { /* сайт останется как есть */ }
})();
