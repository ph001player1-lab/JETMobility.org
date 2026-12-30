/*
 * «📺 ТВ» — табло из офиса (jetmobility.org/tv) в портале: владелец, админ, менеджер (решение владельца 30.12).
 * Карточки, цвета и порядок те же — считает сервер (/board, monitor.js). Здесь карточку можно нажать:
 *   заявка — откроется заявка; кнопки «Беру» и «Написать» (переписка с клиентом);
 *   выдача — карточка брони; «Готова», «Выдать», «Отменить»;
 *   возврат — карточка аренды; «Принять», «Продлить».
 * Кнопки открывают те же окна, что и в других разделах, с их подтверждениями. Показываем все карточки, без «ещё N».
 */
(function () {
  'use strict';

  const EVERY_MS = 10000;
  const LOST_MS = 45000;
  const DOTS = { black: '#111', white: '#fff', grey: '#8b9196', silver: '#c9ced2', red: '#d3231d', blue: '#2b62d9', green: '#2f8f46', yellow: '#f3c51b', orange: '#f07a16',
    brown: '#7a5230', gold: '#c9a24a', beige: '#d9c7a3', purple: '#7b4bb3', pink: '#e88fb0' };
  const COLOURS = { black: 'чёрный', white: 'белый', grey: 'серый', silver: 'серебристый', red: 'красный', blue: 'синий', green: 'зелёный', yellow: 'жёлтый', orange: 'оранжевый',
    brown: 'коричневый', gold: 'золотой', beige: 'бежевый', purple: 'фиолетовый', pink: 'розовый' };
  const SAY = { new: 'новая заявка', wait: 'клиент ждёт ответа', bot: 'бот зовёт менеджера', here: 'клиент в офисе', ready: 'готова', ready_delivery: 'готова, доставка', office_out: 'заберут в офисе',
    delivery: 'доставка', pickup: 'выдача', office_back: 'вернут в офис', collect: 'забираем сами', return: 'возврат', yesterday: 'возврат со вчера' };
  const TYPES = { scooter: 'Скутер', motorcycle: 'Мотоцикл', motorbike: 'Мотоцикл', car: 'Машина', question: 'Вопрос', request: 'Заявка' };
  const COLS = [
    ['requests', 'Заявки', 'Никто не ждёт', 'ждут ответа'],
    ['pickups', 'Выдача сегодня', 'Выдач сегодня больше нет', 'впереди выдач'],
    ['returns', 'Возврат сегодня', 'Возвратов сегодня больше нет', 'впереди возвратов']
  ];

  function create(ctx) {
    const { api, esc } = ctx;
    const tr = (text, vars) => window.trRu(text, vars);
    const st = { data: null, drift: 0, okAt: 0, asked: 0, loading: false, busy: '', msg: '', drawn: {} };
    const root = () => document.querySelector('.tvb');
    const now = () => Date.now() + st.drift;
    const two = (n) => String(n).padStart(2, '0');
    // Время Пхукета, какой бы пояс ни стоял на компьютере
    const hm = (ms) => { const d = new Date(ms + 7 * 3600000); return `${d.getUTCHours()}:${two(d.getUTCMinutes())}`; };
    const waited = (ms) => {
      const m = Math.max(0, Math.floor(ms / 60000));
      return m < 60 ? tr('{n} мин', { n: m }) : m < 1440 ? tr('{h} ч {m} мин', { h: Math.floor(m / 60), m: two(m % 60) }) : tr('{n} дн.', { n: Math.floor(m / 1440) });
    };

    /* ------------------------------------------------------------ Карточка */

    /** Кнопки карточки: главное действие — первым */
    function buttons(col, c) {
      const b = (act, text, main) => `<button type="button" class="tvb-b${main ? ' tvb-b--main' : ''}" data-tv-act="${act}"${st.busy ? ' disabled' : ''}>${text}</button>`;
      const l = c.link || {};
      const out = [];
      if (col === 'requests') {
        if (l.take && ctx.canTake()) out.push(b('take', `✋ ${esc(tr('Беру'))}`, true));
        if (ctx.canChat() && (l.request || l.chat)) out.push(b('chat', `💬 ${esc(tr('Написать'))}`, !out.length));
      } else if (col === 'pickups') {
        const here = c.say === 'here';
        if (!here) out.push(b('ready', c.ready ? `↩️ ${esc(tr('Не готова'))}` : `✅ ${esc(tr('Готова'))}`, !c.ready));
        if (l.deal && ctx.mayOp('issue')) out.push(b('issue', `🔑 ${esc(tr('Выдать'))}`, here || c.ready));
        if (here && l.chat && ctx.canChat()) out.push(b('chat', `💬 ${esc(tr('Написать'))}`));
        if (l.deal && ctx.mayOp('booking')) out.push(b('cancel', `✖ ${esc(tr('Отменить'))}`));
      } else if (l.deal) {
        if (ctx.mayOp('return')) out.push(b('return', `↩️ ${esc(tr('Принять возврат'))}`, true));
        if (ctx.mayOp('extend')) out.push(b('extend', `📅 ${esc(tr('Продлить'))}`));
      }
      return out.length ? `<div class="tvb-foot">${out.join('')}</div>` : '';
    }

    function card(col, c, i) {
      const l = c.link || {};
      const model = l.type ? tr(TYPES[l.type] || TYPES.request) : c.model;
      const dot = c.colour ? `<i class="tvb-dot" style="background:${DOTS[c.colour] || '#888'}"></i>${esc(tr(COLOURS[c.colour] || c.colour))}` : '';
      const time = c.since ? waited(now() - c.since) : c.at ? hm(c.at) : tr('сегодня');
      return `<article class="tvb-card tvb-l${c.level}${c.ready ? ' is-ok' : ''}" data-tv-card="${col}:${i}">
        <button type="button" class="tvb-main" data-tv-open title="${esc(tr(col === 'requests' ? 'Открыть заявку' : l.deal ? 'Открыть карточку' : 'Открыть технику'))}">
          ${c.photo ? `<span class="tvb-pic" style="background-image:url('${esc(ctx.photo(c.photo))}')"></span>` : ''}
          <span class="tvb-in"><span class="tvb-top"><b>${esc(c.code)}</b><b>${esc(time)}</b></span>
          <span class="tvb-car">${c.plate ? `<b class="tvb-plate">${esc(c.plate)}</b>` : ''}<span>${esc(model)}</span></span>
          <span class="tvb-say">${esc(tr(SAY[c.say] || c.say))}${dot ? ` · ${dot}` : ''}</span></span>
        </button>${buttons(col, c)}</article>`;
    }

    /* ------------------------------------------------------------ Экран */

    function render() {
      st.drawn = {};
      setTimeout(paint, 0);
      return `<section class="tvb">
        <header class="tvb-head"><div class="tvb-sums" data-tv-part="sums"></div>
          <div class="tvb-side"><span class="tvb-note" data-tv-part="note" role="status"></span><b class="tvb-clock" data-tv-part="clock"></b>
          <a class="tvb-link" href="https://jetmobility.org/tv" target="_blank" rel="noopener">📺 ${esc(tr('На телевизор'))}<small>jetmobility.org/tv</small></a></div></header>
        <div class="tvb-cols">${COLS.map(([id, title]) => `<section class="tvb-col" id="tvb-${id}"><h2>${esc(tr(title))}</h2><div class="tvb-list" data-tv-part="${id}"></div></section>`).join('')}</div>
      </section>`;
    }

    /** Меняем только то, что поменялось: иначе мигание красных карточек начиналось бы заново каждую секунду */
    function put(part, html) {
      if (st.drawn[part] === html) return;
      const node = root()?.querySelector(`[data-tv-part="${part}"]`);
      if (!node) return;
      st.drawn[part] = html;
      node.innerHTML = html;
    }
    function paint() {
      if (!root()) return;
      put('clock', hm(now()));
      const d = st.data;
      put('note', esc(st.msg || (st.asked && Date.now() - st.okAt > LOST_MS && Date.now() - st.asked > 5000 ? tr('Нет связи') : '')));
      if (!d) { COLS.forEach(([id]) => put(id, `<p class="tvb-empty">${esc(tr('Загружаю…'))}</p>`)); return; }
      for (const [id, , none] of COLS) put(id, d[id].length ? d[id].map((c, i) => card(id, c, i)).join('') : `<p class="tvb-empty">${esc(tr(none))}</p>`);
      put('sums', [...COLS.map(([id, , , sum]) => `<button type="button" class="tvb-sum" data-tv-go="${id}"><b>${d[id].length}</b>${esc(tr(sum))}</button>`),
        `<span class="tvb-sum"><b>${d.done}</b>${esc(tr('выдали сегодня'))}</span>`].join(''));
    }

    async function load() {
      if (st.loading) return;
      st.loading = true;
      st.asked = Date.now();
      if (!st.okAt) st.okAt = Date.now();
      try {
        const d = await api('/board');
        Object.assign(st, { data: d, drift: d.now - Date.now(), okAt: Date.now() });
      } catch { /* связи нет — покажем прошлое и надпись */ }
      st.loading = false;
      paint();
    }
    /** Раз в секунду, пока вкладка открыта: часы и минуты ожидания; раз в 10 секунд — свежие карточки */
    function tick() {
      if (!root() || document.hidden) return;
      paint();
      if (Date.now() - st.asked > EVERY_MS) load();
    }
    setInterval(tick, 1000);

    /* ------------------------------------------------------------ Нажатия */

    async function run(key, fn) {
      if (st.busy) return;
      st.busy = key;
      st.msg = '';
      paint();
      try { await fn(); } catch (err) {
        st.msg = err?.code === 'already_taken' ? tr('Заявку уже взяли') : tr('Не получилось — попробуйте ещё раз');
        setTimeout(() => { st.msg = ''; paint(); }, 4000);
      }
      st.busy = '';
      await load();
    }

    function onClick(event) {
      const go = event.target.closest('[data-tv-go]');
      if (go) { document.getElementById(`tvb-${go.dataset.tvGo}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return true; }
      const box = event.target.closest('[data-tv-card]');
      if (!box) return false;
      const [col, i] = box.dataset.tvCard.split(':');
      const c = st.data?.[col]?.[Number(i)];
      if (!c) return true;
      const l = c.link || {};
      const act = event.target.closest('[data-tv-act]')?.dataset.tvAct;
      const chat = () => ctx.openChat(l.request ? { request: l.request } : { key: l.chat });
      if (act === 'take') run('take', () => ctx.takeRequest(l.request));
      else if (act === 'chat') chat();
      else if (act === 'ready') run('ready', () => api('/board/ready', { body: { plate: c.plate, on: !c.ready } }));
      else if (act === 'cancel') ctx.cancelDeal(l.deal);
      else if (act) ctx.dealAct(l.deal, act);
      else if (!event.target.closest('[data-tv-open]')) return false;
      else if (l.request) ctx.openRequest(l.request);
      else if (l.deal) ctx.openDeal(l.deal);
      else if (c.plate) ctx.openVehicle(c.plate);
      else if (l.chat) chat();
      return true;
    }

    return { load, render, onClick };
  }

  window.STAFF_TV = { create };
})();
