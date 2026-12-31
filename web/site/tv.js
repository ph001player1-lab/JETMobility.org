/*
 * Табло в офис (/tv): заявки, выдачи и возвраты. Только показывает: поменять здесь ничего нельзя.
 * Три вида сразу: табло на весь экран, колонка справа от видео и строка под видео на весь экран; какой виден —
 * решает tvplay.js (класс страницы).
 * Браузеры телевизоров старые, поэтому язык — ES5, запросы — XMLHttpRequest. Каждые 10 секунд спрашивает
 * /api/public/board, время и минуты ожидания пересчитывает сам (по часам сервера: на телевизоре часы часто сбиты).
 */
(function () {
  'use strict';

  var EVERY = 10000;          // как часто спрашивать сервер
  var LOST = 45000;           // столько без ответа — пишем, что связи нет
  var BIG = 4;                // карточек в колонке: до стольких — крупно
  var MAX = 7;                // больше не помещается — внизу «ещё N»
  var SLOTS = 5;              // карточек в колонке рядом с видео
  var PINNED = 3;             // из них наверху всегда — кто ждёт ответа
  var TURN = 8000;            // выдачи и возвраты рядом с видео сменяют друг друга
  var DOTS = { black: '#111', white: '#fff', grey: '#8b9196', silver: '#c9ced2', red: '#d3231d', blue: '#2b62d9', green: '#2f8f46', yellow: '#f3c51b', orange: '#f07a16',
    brown: '#7a5230', gold: '#c9a24a', beige: '#d9c7a3', purple: '#7b4bb3', pink: '#e88fb0' };
  var EMPTY = {
    requests: ['Nobody is waiting', 'Никто не ждёт'],
    pickups: ['No more pick-ups today', 'Выдач сегодня больше нет'],
    returns: ['No more returns today', 'Возвратов сегодня больше нет']
  };

  var data = null;
  var drift = 0;              // часы сервера минус часы телевизора
  var okAt = 0;
  var born = new Date().getTime();
  var drawn = {};
  var lost = '';              // строка «нет связи»
  var known = null;           // карточки прошлого показа: новая выезжает
  var version = document.body.getAttribute('data-v');

  function el(id) { return document.getElementById(id); }
  function now() { return new Date().getTime() + drift; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function two(n) { return n < 10 ? '0' + n : String(n); }
  // Время Пхукета (+7) — какой бы пояс ни стоял на телевизоре
  function hm(ms) { var d = new Date(ms + 7 * 3600000); return d.getUTCHours() + ':' + two(d.getUTCMinutes()); }
  function waited(ms) {
    var m = Math.max(0, Math.floor(ms / 60000));
    if (m < 60) return m + ' <i>min</i>';
    if (m < 1440) return Math.floor(m / 60) + '<i>h</i> ' + two(m % 60);
    return Math.floor(m / 1440) + ' <i>d</i>';
  }

  function fit() {
    var w = document.documentElement.clientWidth || window.innerWidth;
    var h = document.documentElement.clientHeight || window.innerHeight;
    document.documentElement.style.fontSize = Math.min(w / 100, h / 56.25) + 'px';
  }

  function timeOf(c) {
    if (c.since) return waited(now() - c.since);
    return c.at ? hm(c.at) : '<i>today</i>';
  }

  function card(c, fresh) {
    var cls = 'card l' + c.level + (c.photo ? '' : ' nopic') + (c.ready ? ' ok' : '') + (fresh ? ' new' : '');
    var tone = c.colour ? '<i class="dot" style="background:' + (DOTS[c.colour] || '#888') + '"></i>' + esc(c.colour) : '';
    var car = (c.plate ? '<b class="plate">' + esc(c.plate) + '</b>' : '')
      + esc(c.model) + (c.modelRu ? ' <span class="ru">' + esc(c.modelRu) + '</span>' : '')
      + (tone && !c.photo ? ' <span class="ru">' + tone + '</span>' : '');
    return '<div class="' + cls + '">'
      + (c.photo ? '<div class="pic" style="background-image:url(&quot;' + esc(encodeURI(c.photo)) + '&quot;)">' + (tone ? '<div class="tone">' + tone + '</div>' : '') + '</div>' : '')
      + '<div class="in"><div class="code">' + esc(c.code) + '</div><div class="time">' + timeOf(c) + '</div>'
      + '<div class="car">' + car + '</div>'
      + '<div class="say">' + esc(c.say[0]) + ' <span>· ' + esc(c.say[1]) + '</span></div></div></div>';
  }

  // Перерисовываем колонку, только если она поменялась: иначе мигание красных карточек начиналось бы заново каждую секунду
  function put(node, html, key) {
    if (drawn[key] === html) return;
    drawn[key] = html;
    node.innerHTML = html;
  }

  function column(name, seen) {
    var list = data[name];
    var node = el(name).getElementsByTagName('div')[0];
    // Пять карточек — чуть мельче, шесть и семь — в две строки: колонка видна целиком
    var size = list.length > BIG + 1 ? ' many' : list.length > BIG ? ' five' : '';
    var shown = list.length > MAX ? MAX - 1 : list.length;
    var html = '';
    var i;
    for (i = 0; i < shown; i += 1) {
      var id = name + list[i].code + list[i].plate;
      seen[id] = 1;
      html += card(list[i], known && !known[id]);
    }
    if (list.length > shown) html += '<div class="more">+' + (list.length - shown) + ' more · ещё ' + (list.length - shown) + '</div>';
    if (!list.length) html = '<div class="empty">' + EMPTY[name][0] + '<span>' + EMPTY[name][1] + '</span></div>';
    node.className = 'list' + size;
    put(node, html, name);
  }

  /* ---------- Колонка рядом с видео: кто ждёт — всегда наверху, ниже по очереди выдачи и возвраты */

  function titled(en, ru, n, dots) { return '<h2>' + en + (dots || '') + '<span>' + ru + ' · ' + n + '</span></h2>'; }

  function section(name, en, ru) {
    var html = titled(en, ru, data[name].length);
    for (var i = 0; i < data[name].length; i += 1) html += card(data[name][i], false);
    return html + (data[name].length ? '' : '<div class="none">' + EMPTY[name][0] + ' · ' + EMPTY[name][1] + '</div>');
  }

  function pages(room) {
    var out = [];
    var add = function (name, en, ru) {
      var list = data[name];
      for (var i = 0; i < list.length; i += room) out.push({ en: en, ru: ru, n: list.length, cards: list.slice(i, i + room) });
    };
    add('pickups', 'Pick-ups', 'выдача');
    add('returns', 'Returns', 'возврат');
    return out;
  }

  function side() {
    var wait = data.requests;
    var top = wait.slice(0, PINNED);
    var html = (lost ? '<div class="lost">' + lost + '</div>' : '') + titled('Waiting', 'ждут ответа', wait.length);
    var i;
    for (i = 0; i < top.length; i += 1) html += card(top[i], known && !known['requests' + top[i].code + top[i].plate]);
    if (wait.length > top.length) html += '<div class="more">+' + (wait.length - top.length) + ' more · ещё ' + (wait.length - top.length) + '</div>';
    if (!wait.length) html += '<div class="none">' + EMPTY.requests[0] + ' · ' + EMPTY.requests[1] + '</div>';
    put(el('wait'), html, 'wait');

    // Всё помещается — показываем разом, сменять нечего
    var room = SLOTS - top.length;
    if (data.pickups.length + data.returns.length <= room) { put(el('plan'), section('pickups', 'Pick-ups', 'выдача') + section('returns', 'Returns', 'возврат'), 'plan'); return; }
    var list = pages(room);
    var at = Math.floor(new Date().getTime() / TURN) % list.length;
    var dots = '';
    for (i = 0; list.length > 1 && i < list.length; i += 1) dots += '<i class="' + (i === at ? 'on' : '') + '"></i>';
    html = titled(list[at].en, list[at].ru, list[at].n, dots ? '<em>' + dots + '</em>' : '');
    for (i = 0; i < list[at].cards.length; i += 1) html += card(list[at].cards[i], false);
    put(el('plan'), html, 'plan');
  }

  /* ---------- Строка под видео на весь экран: самое срочное и сколько всего */

  function strip() {
    var hot = data.requests[0];
    put(el('strip'), (hot ? '<div class="hot l' + hot.level + '">' + esc(hot.code) + ' · ' + timeOf(hot) + '</div>' : '')
      + '<div><b>' + data.requests.length + '</b> waiting <span>ждут</span></div><div><b>' + data.pickups.length + '</b> pick-ups <span>выдачи</span></div>'
      + '<div><b>' + data.returns.length + '</b> returns <span>возвраты</span></div><div class="name">JET <span>Mobility</span> ' + hm(now()) + '</div>', 'strip');
  }

  function sum(n, en, ru) { return '<div class="sum"><b>' + n + '</b><div>' + en + '<span>' + ru + '</span></div></div>'; }

  function draw(fromServer) {
    put(el('clock'), hm(now()), 'clock');
    put(el('side').getElementsByTagName('b')[0], hm(now()), 'clock2');
    lost = new Date().getTime() - okAt > LOST ? 'No connection' + (data ? ', shown as of ' + hm(data.now) : '') + ' · нет связи' : '';
    put(el('note'), lost, 'note');
    if (!data) return;
    var seen = {};
    column('requests', seen);
    column('pickups', seen);
    column('returns', seen);
    side();
    strip();
    if (fromServer) known = seen;
    put(el('sums'), sum(data.requests.length, 'waiting', 'ждут ответа') + sum(data.pickups.length, 'pick-ups left', 'впереди выдач')
      + sum(data.returns.length, 'returns left', 'впереди возвратов') + sum(data.done, 'issued today', 'выдали сегодня'), 'sums');
  }

  function ask() {
    var x = new XMLHttpRequest();
    var done = false;
    function next() { if (!done) { done = true; setTimeout(ask, EVERY); } }
    try {
      x.open('GET', '/api/public/board?t=' + new Date().getTime(), true);
      x.timeout = 20000;
      x.onreadystatechange = function () {
        if (x.readyState !== 4) return;
        if (x.status === 200) {
          try {
            var fresh = JSON.parse(x.responseText);
            // Вышла новая версия табло — обновляем страницу сами (не чаще раза в минуту)
            if (fresh.v !== version && new Date().getTime() - born > 60000) { window.location.reload(); return; }
            data = fresh;
            drift = fresh.now - new Date().getTime();
            okAt = new Date().getTime();
            draw(true);
          } catch (e) { /* ответ не дочитался — спросим ещё раз */ }
        }
        next();
      };
      x.ontimeout = next;
      x.onerror = next;
      x.send();
    } catch (e) { next(); }
  }

  fit();
  window.onresize = fit;
  okAt = new Date().getTime();
  draw(false);
  setInterval(function () { draw(false); }, 1000);
  ask();
}());
