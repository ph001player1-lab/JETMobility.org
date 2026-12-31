/*
 * Телевизор в офисе (/tv): видео, музыка и меню с пульта. Меняет только показ, в портал отсюда ничего не уходит.
 *
 * Трафик ограничен, поэтому потока нет: ролик и музыка скачиваются целиком один раз и крутятся из памяти.
 * Браузер умеет хранить файлы — берём их оттуда и после выключения. Не скачалось, не поместилось или не играет —
 * вместо видео идут фото. Один файл за день скачиваем не больше LOADS раз, сколько бы ни перезагружали страницу.
 *
 * Браузеры телевизоров старые — только прежний язык (ES5). Заявки рисует tv.js.
 */
(function () {
  'use strict';

  var HIDE = 8000;            // меню прячется само
  var SLIDE = 9000;           // фото сменяют друг друга
  var START = 20000;          // столько ждём, что ролик пойдёт
  var LOADS = 3;              // загрузок одного файла в день
  var KEEP = 2;               // стилей музыки в памяти сразу
  var MODES = [['board', 'Board', 'Табло'], ['mix', 'Video + board', 'Видео и заявки'], ['video', 'Video', 'Видео']];
  var STYLES = { house: ['House', ''], lounge: ['Lounge', ''], rock: ['Rock', ''], hiphop: ['Hip-hop', ''], sea: ['Sea', 'Море'] };
  var OFF = ['off', 'Off', 'Без звука'];

  function el(id) { return document.getElementById(id); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function now() { return new Date().getTime(); }

  /* ---------- Память устройства: выбор пульта и сколько раз сегодня скачивали */

  function recall(key) { try { return JSON.parse(window.localStorage.getItem('tv.' + key)); } catch (e) { return null; } }
  function keep(key, value) { try { window.localStorage.setItem('tv.' + key, JSON.stringify(value)); } catch (e) { /* хранить негде */ } }

  var saved = recall('set') || {};
  var set = { mode: saved.mode || 'mix', music: saved.music || 'house', vol: typeof saved.vol === 'number' ? saved.vol : 60 };
  var list = null;            // что готово на сервере
  var one = recall('one') === true || /Web0S|WebOS|NetCast/i.test(navigator.userAgent);   // играет только что-то одно
  var denied = false;         // звук без нажатия на пульт браузер не включает
  var loading = {};           // { ключ: доля } — что скачивается сейчас
  var held = {};              // { ключ: адрес в памяти }
  var order = [];             // стили музыки в памяти, старые впереди
  var broken = {};            // не играет или не поместилось
  var photos = [];            // загруженные фото
  var video = null;
  var audio = null;

  function saveSet() { keep('set', set); }
  function today() { var d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
  function loads(url) { var l = recall('loads'); return l && l.day === today() ? l.n[url] || 0 : 0; }
  function noteLoad(url) {
    var l = recall('loads');
    if (!l || l.day !== today()) l = { day: today(), n: {} };
    l.n[url] = (l.n[url] || 0) + 1;
    keep('loads', l);
  }

  /* ---------- Скачать целиком: сначала — из хранилища браузера, потом с сервера */

  function store(run, none) {
    try { window.caches.open('tv').then(run)['catch'](none); } catch (e) { none(); }
  }

  /** Адрес в памяти — в done(адрес), причина отказа — в fail('later' | 'broken') */
  function fetchWhole(key, item, done, fail) {
    var x = null;
    var ended = false;
    function finish(blob) {
      if (ended) return;
      ended = true;
      delete loading[key];
      try { done(window.URL.createObjectURL(blob)); } catch (e) { fail('broken'); }
    }
    function stop(why) { if (!ended) { ended = true; delete loading[key]; fail(why); } }
    function fromServer() {
      if (ended) return;
      if (loads(item.url) >= LOADS) { stop('later'); return; }
      try {
        x = new XMLHttpRequest();
        x.open('GET', item.url, true);
        x.responseType = 'blob';
        x.onprogress = function (e) { if (!ended) { loading[key] = e.loaded / item.size; caption(); } };
        x.onerror = function () { stop('later'); };
        x.onload = function () {
          if (x.status !== 200) { stop('later'); return; }
          // Ответ пришёл, а файла нет — не поместился в память
          if (!x.response || x.response.size !== item.size) { stop('broken'); return; }
          var blob = x.response;
          store(function (box) { return box.put(item.url, new window.Response(blob, { headers: { 'Content-Length': String(item.size) } })); }, function () { /* хранить негде */ });
          finish(blob);
        };
        // Попытку считаем до скачивания: страница, которая падает от нехватки памяти, не будет качать по кругу
        noteLoad(item.url);
        x.send();
      } catch (e) { stop('broken'); }
    }
    loading[key] = 0;
    store(function (box) {
      return box.match(item.url).then(function (hit) { return hit ? hit.blob() : null; }).then(function (blob) {
        if (blob && blob.size === item.size) finish(blob); else fromServer();
      });
    }, fromServer);
    return function () { if (!ended) { ended = true; delete loading[key]; if (x) x.abort(); } };
  }

  /** Старые ролики и музыка из хранилища больше не нужны */
  function sweep() {
    store(function (box) {
      return box.keys().then(function (keys) {
        var need = list.video ? [list.video.url] : [];
        var i;
        for (i = 0; i < list.music.length; i += 1) need.push(list.music[i].url);
        for (i = 0; i < keys.length; i += 1) if (need.indexOf(keys[i].url.replace(/^https?:\/\/[^/]+/, '')) < 0) box['delete'](keys[i]);
      });
    }, function () { /* хранить негде */ });
  }

  /* ---------- Что показывать */

  function song() {
    for (var i = 0; list && i < list.music.length; i += 1) if (list.music[i].key === set.music) return list.music[i];
    return null;
  }
  function wantSound() { return !!song() && set.vol > 0 && !broken[set.music]; }
  /** Телевизор играет только что-то одно: с музыкой — фото, без музыки — видео */
  function wantVideo() { return !!(list && list.video) && !broken.video && !(one && wantSound() && !denied); }
  function mode() { return (list && list.video && held.video && wantVideo()) || photos.length ? set.mode : 'board'; }

  function look() {
    var m = mode();
    document.body.className = 'm-' + m + (menuOn ? ' menu-on' : '') + (playingVideo() && m !== 'board' ? ' film' : '');
    caption();
  }

  /* ---------- Видео */

  var wentAt = 0;             // когда ролик попросили играть
  var went = false;           // и он пошёл
  function playingVideo() { return !!video && went && wantVideo(); }

  function videoOff(why) {
    broken.video = why;
    keep('novideo', list.v);
    went = false;
    if (video) { video.removeAttribute('src'); try { video.load(); } catch (e) { /* уже пуст */ } el('stage').removeChild(video); video = null; }
    if (held.video) { window.URL.revokeObjectURL(held.video); delete held.video; }
    look();
  }

  function start(media, refused) {
    var p;
    try { p = media.play(); } catch (e) { return; }
    if (p && p['catch']) p['catch'](function (e) { if (refused && e && e.name === 'NotAllowedError') refused(); });
  }

  function film() {
    var need = wantVideo() && set.mode !== 'board';
    if (need && !held.video && loading.video === undefined && !film.wait) {
      fetchWhole('video', list.video, function (url) { held.video = url; film(); }, function (why) {
        if (why === 'broken') { videoOff(why); return; }
        // Сеть или дневной предел: пока идут фото, через полчаса попробуем ещё
        film.wait = setTimeout(function () { film.wait = 0; film(); }, 1800000);
        look();
      });
    }
    if (held.video && !video) {
      video = document.createElement('video');
      video.muted = true;
      video.loop = true;
      video.setAttribute('muted', '');
      video.setAttribute('loop', '');
      video.setAttribute('playsinline', '');
      video.setAttribute('webkit-playsinline', '');
      video.onplaying = function () { went = true; look(); };
      video.onerror = function () { if (video && video.getAttribute('src')) videoOff('broken'); };
      video.src = held.video;
      el('stage').appendChild(video);
      wentAt = 0;
    }
    if (!video) { look(); return; }
    if (need) { if (video.paused) { if (!wentAt) wentAt = now(); start(video); } } else { wentAt = 0; if (!video.paused) video.pause(); }
    look();
  }

  /* ---------- Музыка */

  var cancelSong = null;
  var songTimer = 0;

  function mute() { denied = true; film(); }

  function sound() {
    var s = song();
    if (!audio) {
      audio = document.createElement('audio');
      audio.loop = true;
      audio.onplaying = function () { denied = false; film(); };
      audio.onerror = function () { if (audio.getAttribute('src')) { broken[audio.getAttribute('data-key')] = 'broken'; audio.removeAttribute('src'); film(); } };
    }
    audio.volume = set.vol / 100;
    if (!wantSound()) { if (!audio.paused) audio.pause(); return; }
    if (held[s.key]) {
      if (audio.getAttribute('data-key') !== s.key || !audio.getAttribute('src')) { audio.setAttribute('data-key', s.key); audio.src = held[s.key]; }
      if (audio.paused) start(audio, mute);
      return;
    }
    if (!audio.paused) audio.pause();
    if (loading[s.key] !== undefined || sound.wait === s.key) return;
    if (cancelSong) cancelSong();
    cancelSong = fetchWhole(s.key, s, function (url) {
      held[s.key] = url;
      order.push(s.key);
      // Лишнее из памяти — но не то, что играет
      for (var i = 0; order.length > KEEP && i < order.length; i += 1) if (order[i] !== set.music) { window.URL.revokeObjectURL(held[order[i]]); delete held[order[i]]; order.splice(i, 1); break; }
      sound();
    }, function (why) {
      if (why === 'broken') { broken[s.key] = why; film(); return; }
      sound.wait = s.key;
      setTimeout(function () { sound.wait = ''; sound(); }, 1800000);
      caption();
    });
    caption();
  }

  /* ---------- Подпись: что играет (автора песни просит указывать лицензия) и что загружается */

  var said = '';
  function percent(x) { return Math.min(99, Math.round(x * 100)) + '%'; }
  function caption() {
    var s = song();
    var text = '';
    var i;
    if (loading.video !== undefined && set.mode !== 'board') text = 'Loading video · Загружаю видео ' + percent(loading.video);
    else if (s && loading[s.key] !== undefined && set.vol > 0) text = 'Loading music · Загружаю музыку ' + percent(loading[s.key]);
    // Дневной потолок сервера или нет связи: без строки казалось бы, что кнопка не работает
    else if (s && set.vol > 0 && sound.wait === s.key) text = 'Music will load later · Музыка загрузится позже';
    else if (denied && wantSound()) text = '♪ Press OK or click for music · Нажмите OK, чтобы включить музыку';
    else if (s && audio && !audio.paused) {
      var title = '';
      for (i = 0; i < s.tracks.length; i += 1) if (audio.currentTime >= s.tracks[i].at) title = s.tracks[i].title;
      text = title ? '♪ ' + title + ' · ' + list.credit : '';
    }
    if (text === said) return;
    said = text;
    el('playing').innerHTML = esc(text);
    el('playing').style.display = text ? 'block' : 'none';
  }

  /* ---------- Фото: два слоя, верхний проявляется */

  var slide = -1;
  var layers = [];
  var upper = 0;
  function nextPhoto() {
    if (!photos.length || mode() === 'board' || playingVideo()) return;
    slide = (slide + 1) % photos.length;
    upper = 1 - upper;
    layers[upper].style.backgroundImage = 'url("' + photos[slide] + '")';
    layers[upper].className = 'ph on';
    layers[1 - upper].className = 'ph';
  }
  function loadPhotos(i) {
    if (!list || i >= list.photos.length) return;
    var img = new Image();
    img.onload = function () {
      photos.push(list.photos[i]);
      if (photos.length === 1) { look(); nextPhoto(); }
      setTimeout(function () { loadPhotos(i + 1); }, 1500);
    };
    img.onerror = function () { setTimeout(function () { loadPhotos(i + 1); }, 5000); };
    img.src = list.photos[i];
  }

  /* ---------- Меню: стрелки и OK, мышь или цифры 1, 2, 3 */

  var menuOn = false;
  var hideTimer = 0;
  var at = [0, 0];
  var rows = [];

  function button(row, col, act, value, en, ru, on) {
    return '<button type="button" data-act="' + act + '" data-value="' + value + '" class="' + (on ? 'on' : '') + (at[0] === row && at[1] === col ? ' at' : '') + '">'
      + en + (ru ? '<span>' + ru + '</span>' : '') + '</button>';
  }

  function build() {
    var i;
    var music = [];
    for (i = 0; i < list.music.length; i += 1) if (STYLES[list.music[i].key]) music.push([list.music[i].key].concat(STYLES[list.music[i].key]));
    rows = [MODES, music.concat([OFF]), [['-', '−', ''], ['+', '+', '']]];
    if (document.documentElement.requestFullscreen && document.fullscreenEnabled) rows[2].push(['full', 'Full screen', 'На весь экран']);
  }

  function drawMenu() {
    var names = [['Screen', 'Экран', 'mode'], ['Music', 'Музыка', 'music'], ['Sound', 'Громкость', 'vol']];
    var html = '';
    var r;
    var c;
    for (r = 0; r < rows.length; r += 1) {
      html += '<div class="row"><em>' + names[r][0] + '<span>' + names[r][1] + '</span></em>';
      for (c = 0; c < rows[r].length; c += 1) {
        html += button(r, c, names[r][2], rows[r][c][0], rows[r][c][1], rows[r][c][2], set[names[r][2]] === rows[r][c][0]);
        if (r === 2 && !c) html += '<b>' + set.vol + '</b>';
      }
      html += '</div>';
    }
    if (one) html += '<div class="hint">This TV plays video or music, not both: with music it shows photos · Этот телевизор не играет видео и музыку вместе: с музыкой идут фото</div>';
    el('menu').innerHTML = html;
  }

  function showMenu() {
    if (!list || !rows.length) return;
    if (!menuOn) { menuOn = true; for (var i = 0; i < 3; i += 1) if (MODES[i][0] === set.mode) at = [0, i]; }
    drawMenu();
    look();
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hideMenu, HIDE);
  }
  function hideMenu() { menuOn = false; clearTimeout(hideTimer); look(); }

  function act(what, value) {
    if (what === 'mode') {
      set.mode = value;
      // Видео не пошло — повторное нажатие пробует ещё раз
      if (value !== 'board' && broken.video) { delete broken.video; keep('novideo', null); }
    }
    if (what === 'music') { set.music = value; delete broken[value]; }
    if (what === 'vol' && value === 'full') { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen(); }
    else if (what === 'vol') set.vol = Math.min(100, Math.max(0, set.vol + (value === '+' ? 10 : -10)));
    saveSet();
    // Стили перебирают подряд — скачиваем тот, на котором остановились
    clearTimeout(songTimer);
    if (what === 'music' && song() && !held[value]) { if (audio) audio.pause(); songTimer = setTimeout(function () { sound(); film(); }, 1200); } else sound();
    film();
    showMenu();
  }

  function place(e) {
    for (var node = e.target; node && node !== document.body; node = node.parentNode) if (node.getAttribute && node.getAttribute('data-act')) return node;
    return null;
  }

  document.addEventListener('keydown', function (e) {
    var k = e.keyCode;
    if (!list || !rows.length) return;
    sound();
    if (k >= 49 && k <= 51) { at = [0, k - 49]; act('mode', MODES[k - 49][0]); return; }
    if (k === 27 || k === 461 || k === 10009 || k === 8) { if (menuOn) { e.preventDefault(); hideMenu(); } return; }
    if (k !== 13 && k !== 32 && (k < 37 || k > 40)) return;
    e.preventDefault();
    if (!menuOn) { showMenu(); return; }
    if (k === 13 || k === 32) {
      var b = rows[at[0]][at[1]];
      act(['mode', 'music', 'vol'][at[0]], b[0]);
      return;
    }
    if (k === 37) at[1] = Math.max(0, at[1] - 1);
    if (k === 39) at[1] = Math.min(rows[at[0]].length - 1, at[1] + 1);
    if (k === 38) at[0] = Math.max(0, at[0] - 1);
    if (k === 40) at[0] = Math.min(rows.length - 1, at[0] + 1);
    at[1] = Math.min(rows[at[0]].length - 1, at[1]);
    showMenu();
  }, false);

  document.addEventListener('click', function (e) {
    var b = place(e);
    sound();
    if (b) act(b.getAttribute('data-act'), b.getAttribute('data-value')); else showMenu();
  }, false);

  var mouse = '';
  document.addEventListener('mousemove', function (e) {
    var here = e.screenX + ':' + e.screenY;
    // Первое «движение» браузер присылает сам, когда мышь лежит
    if (mouse && mouse !== here && (!menuOn || !place(e))) showMenu();
    else if (menuOn && mouse !== here) { clearTimeout(hideTimer); hideTimer = setTimeout(hideMenu, HIDE); }
    mouse = here;
  }, false);

  /* ---------- Раз в пять секунд: идёт ли то, что должно идти */

  var last = { v: -1, a: -1 };
  var alone = 0;
  function watch() {
    var needV = !!video && wantVideo() && set.mode !== 'board' && !document.hidden;
    var needA = !!audio && wantSound() && !!held[set.music] && !denied && !document.hidden;
    var v = video ? video.currentTime : -1;
    var a = audio ? audio.currentTime : -1;
    var runsV = needV && v !== last.v;
    var runsA = needA && a !== last.a;
    last = { v: v, a: a };
    if (needV && !went && wentAt && now() - wentAt > START) { videoOff('broken'); return; }
    // Включили музыку — остановилось видео, или наоборот: такой телевизор играет только что-то одно
    alone = needV && needA && went && runsV !== runsA ? alone + 1 : 0;
    if (alone >= 3) { one = true; keep('one', true); alone = 0; }
    if (needV && !runsV) start(video);
    if (needA && !runsA) start(audio, mute);
    film();
  }

  /* ---------- Что готово на сервере: пока собирает — спрашиваем чаще */

  function ask() {
    var x = new XMLHttpRequest();
    var again = false;
    function next(ms) { if (!again) { again = true; setTimeout(ask, ms); } }
    try {
      x.open('GET', '/api/public/tv', true);
      x.timeout = 20000;
      x.onreadystatechange = function () {
        if (x.readyState !== 4) return;
        var fresh = null;
        try { if (x.status === 200) fresh = JSON.parse(x.responseText); } catch (e) { /* не дочитался */ }
        if (!fresh || !fresh.v) { next(120000); return; }
        // На сервере новый набор и он готов — начинаем с него
        if (list && list.v !== fresh.v && fresh.done) { window.location.reload(); return; }
        if (!list || (list.v === fresh.v && !list.done)) {
          var first = !list;
          var had = list ? list.photos.length : 0;
          list = fresh;
          if (list.video && recall('novideo') === list.v) broken.video = 'broken';
          build();
          if (first || !had) loadPhotos(0);
          if (fresh.done) sweep();
          if (first) { sound(); film(); showMenu(); } else { sound(); film(); if (menuOn) drawMenu(); }
        }
        next(list.done ? 1800000 : 60000);
      };
      x.ontimeout = function () { next(120000); };
      x.onerror = function () { next(120000); };
      x.send();
    } catch (e) { next(120000); }
  }

  layers = [document.createElement('div'), document.createElement('div')];
  layers[0].className = 'ph';
  layers[1].className = 'ph';
  el('stage').appendChild(layers[0]);
  el('stage').appendChild(layers[1]);
  look();
  setInterval(nextPhoto, SLIDE);
  setInterval(caption, 1000);
  setInterval(watch, 5000);
  ask();
}());
