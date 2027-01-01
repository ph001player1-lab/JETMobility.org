/*
 * «🤖 ИИ-диспетчер» на пульте (решение владельца 01.01.2027): робот на радаре стоит там, где работает; рядом — что он делает
 * сейчас, вопросы к вам («Решение» и «На основании») и лента всего, что решил за день. Решает сервер (desk.js), здесь только показ
 * и ответы: «Согласен», «Не согласен», «Мало данных», «Дальше решай сам», «Вернуть как было».
 */
(function () {
  'use strict';

  const ROBOT = '<svg viewBox="0 0 60 60" aria-hidden="true"><path d="M30 4v9" stroke="#ff8a1f" stroke-width="3"/><circle cx="30" cy="4" r="3.5" fill="#ff8a1f"/><rect x="9" y="12" width="42" height="34" rx="15" fill="#ff8a1f"/><path d="M9 30a21 16 0 0 0 42 0v1a15 15 0 0 1-15 15H24A15 15 0 0 1 9 31z" fill="#c9610a"/><rect x="15" y="19" width="30" height="18" rx="9" fill="#15100a"/><circle class="pl-eye" cx="24" cy="28" r="3.6" fill="#ffe0bd"/><circle class="pl-eye" cx="36" cy="28" r="3.6" fill="#ffe0bd"/><path d="M7 24v10M53 24v10" stroke="#f3f1ee" stroke-width="5" stroke-linecap="round"/><path d="M53 34c0 9-8 12-15 12" stroke="#f3f1ee" stroke-width="2.5" fill="none"/><circle cx="36" cy="46" r="3" fill="#f3f1ee"/></svg>';
  /** Метка в ленте: кто решил и чем кончилось */
  const TAG = { ask: ['ждёт вас', 'y'], call: ['позвал человека', 'h'], undone: ['вернули', 'h'], no: ['вы против', 'h'], more: ['уточнили', 'y'], gone: ['решилось само', 'g'], failed: ['не вышло', 'h'], doing: ['делает', 'y'] };

  function create(ctx) {
    const { st, esc, tr, hm, ago, btn, ref, api, run, say, root } = ctx;
    const D = () => st.d?.desk || null;
    const sec = (ms) => Math.max(0, Math.round(ms / 1000));
    const usd = (n) => `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(n || 0)} $`;
    const busy = () => { const d = D(); return d?.on ? d.current || d.now : null; };

    /* ------------------------------------------------------------ Полоса сверху */

    function head() {
      const d = D();
      if (!d) return '';
      if (!d.on) return esc(tr('ИИ-диспетчер выключен'));
      if (d.usd >= d.limit) return esc(tr('ИИ-диспетчер: предел на сегодня, решаете вы'));
      if (d.last && !d.alive) return esc(tr('ИИ-диспетчер не отвечает, решаете вы'));
      if (d.waiting.length) return esc(tr('ИИ-диспетчер ждёт вас: {n}', { n: d.waiting.length }));
      return esc(tr(d.current ? 'ИИ-диспетчер решает' : 'ИИ-диспетчер следит за пультом'));
    }
    function seen() {
      const d = D();
      if (!d) return '';
      if (!d.on) return esc(tr('Тревоги приходят вам как раньше. Включите, и мелкое он будет решать сам, а о важном спросит.'));
      const now = ctx.now();
      const when = d.last ? tr('Пульт проверен {a} с назад, следующая проверка через {b} с.', { a: sec(now - d.last), b: sec((d.next || now) - now) }) : tr('Первая проверка через пару минут после запуска.');
      const where = d.group ? tr('Пишет в группу «{g}».', { g: d.group }) : tr('Пишет лично: {w}.', { w: d.to.join(', ') || tr('никому') });
      return esc([when, where, tr('Сегодня потрачено {a} из {b}.', { a: usd(d.usd), b: usd(d.limit) })].join(' '));
    }
    const counts = () => { const c = D()?.counts; return c ? [['self', 'решил сам'], ['asked', 'спросил вас'], ['called', 'позвал человека'], ['undone', 'вы отменили']].map(([k, t]) => `<div><b>${c[k]}</b><span>${esc(tr(t))}</span></div>`).join('') : ''; };
    const power = () => { const d = D(); return d ? btn(`data-dk="${d.on ? 'off' : 'on'}"`, tr(d.on ? 'Остановить' : 'Включить'), d.on ? 'pl-stop' : 'pl-go') : ''; };

    /* ------------------------------------------------------------ Что делает сейчас */

    const words = (c) => `<form class="pl-own" data-dk-own="${c.id}" data-nodraft><input name="v" maxlength="600" autocomplete="off" placeholder="${esc(tr('Или своими словами, как надо'))}" aria-label="${esc(tr('Или своими словами, как надо'))}"><button type="submit">${esc(tr('Отправить'))}</button></form>`;
    const steps = (c) => `<ul class="pl-steps">${c.steps.map((s) => `<li class="is-${s.st}"><span>${esc(tr(s.text))}<small>${esc(hm(Date.parse(s.at)))}</small></span></li>`).join('')}</ul>`;
    const quote = (text) => (text ? `<p class="pl-quote">${esc(text)}</p>` : '');
    function box(c) {
      if (c.state === 'call' && c.call) return `<div class="pl-dask is-call"><p>${esc(tr('Напишите с рабочего телефона: {w}', { w: c.call.name || '' }))}</p>${quote(c.call.text)}
        <div class="pl-acts"><a class="pl-btn" href="${esc(c.call.link)}" target="_blank" rel="noopener">${esc(tr('Открыть в WhatsApp'))}</a>${btn(`data-dk="sent:${c.id}"`, tr('Отправлено'), 'pl-go')}</div></div>`;
      // Вопрос приходит разобранным: что произошло, что проверено, решение с основанием и другие варианты с последствиями
      const alts = (c.alts || []).map((a, i) => `<button type="button" class="pl-alt" data-dk="alt:${c.id}:${i}"><b>${esc(tr(a.label))}</b>${a.effect ? `<small>${esc(tr(a.effect))}</small>` : ''}</button>`).join('');
      if (c.state === 'ask') return `<div class="pl-dask">${c.story ? `<p>${esc(tr(c.story))}</p>` : ''}${c.checked?.length ? `<p class="pl-dim"><b>${esc(tr('Аналитик проверил'))}:</b> ${esc(c.checked.map((x) => tr(x)).join(', '))}</p>` : ''}<p><b>${esc(tr('Решение'))}:</b> ${esc(tr(c.decision))}</p>${c.because ? `<p><b>${esc(tr('На основании'))}:</b> ${esc(tr(c.because))}</p>` : ''}${quote(tr(c.words))}
        <div class="pl-four">${btn(`data-dk="yes:${c.id}"`, tr('Согласен'), 'pl-go')}${btn(`data-dk="no:${c.id}"`, tr('Не согласен'))}${btn(`data-dk="more:${c.id}"`, tr('Мало данных'))}${c.self ? btn(`data-dk="self:${c.id}"`, tr('Дальше решай сам')) : ''}</div>${alts ? `<p><b>${esc(tr('Другие варианты'))}</b></p><div class="pl-alts">${alts}</div>` : ''}${words(c)}</div>`;
      if (c.state === 'no' && c.alts.length) return `<div class="pl-dask"><p><b>${esc(tr('Как надо?'))}</b></p><div class="pl-alts">${alts}</div><div class="pl-acts">${btn(`data-dk="none:${c.id}"`, tr('Ничего не делать'))}</div>${words(c)}</div>`;
      return '';
    }
    const title = (c) => (c.card ? `<button type="button" class="pl-link" data-pl-card="${ref({ card: c.card })}">${esc(tr(c.title))}</button>` : esc(tr(c.title)));
    function now() {
      const d = D();
      if (!d) return '';
      const open = [...d.waiting, ...d.feed.filter((c) => c.state === 'no' && c.alts.length)];
      const think = d.on && d.current ? `<article class="pl-dcase"><h4>${esc(tr(d.current.title))}</h4><ul class="pl-steps"><li class="is-wait"><span>${esc(tr('Собираю факты и выбираю решение'))}</span></li></ul></article>` : '';
      const list = open.map((c) => `<article class="pl-dcase"><h4>${title(c)}</h4>${c.steps.length ? steps(c) : ''}${box(c)}</article>`).join('');
      const last = !list && !think && d.now ? `<article class="pl-dcase"><h4>${title(d.now)}</h4>${steps(d.now)}<p>${esc(tr(d.now.decision))}</p></article>` : '';
      const idle = list || think || last ? '' : `<p class="pl-dim">${esc(tr(d.on ? 'Ждать нечего: вопросов к вам нет, новых тревог нет.' : 'Сейчас ничего: диспетчер выключен.'))}</p>`;
      return `${think}${list}${last}${idle}${trust(d)}`;
    }
    /** Что ему можно без вопроса: нажал — поменял */
    function trust(d) {
      const b = (t) => `<button type="button" data-dk="trust:${t.kind}:${t.free ? 0 : 1}" aria-pressed="${t.free}">${esc(tr(t.title))}${!t.free && t.yes ? ` ${t.yes}/5` : ''}</button>`;
      return `<div class="pl-dtrust"><h4>${esc(tr('Делает без вопроса'))}<span>${esc(tr('нажмите, чтобы разрешить или запретить'))}</span></h4><div class="pl-seg">${d.trust.map(b).join('')}</div>
        <p class="pl-dim">${esc(tr('Всегда спрашивает вас'))}: ${esc(d.always.map((t) => tr(t).toLowerCase()).join(', '))}.</p>${(d.away || []).map((a) => `<p class="pl-dim pl-daway">${esc(tr('Не спрашивает: {w}', { w: a.name }))} ${btn(`data-dk="back:${esc(a.name)}"`, tr('Снова спрашивать'))}</p>`).join('')}${d.group ? '' : `<p class="pl-dim">${esc(tr('Чтобы вопросы шли отдельно, создайте в Telegram группу «Диспетчер» и добавьте туда нашего бота: он подключится сам.'))}</p>`}</div>`;
    }

    /* ------------------------------------------------------------ Лента за день */

    function feed() {
      const d = D();
      if (!d) return '';
      const row = (c) => {
        const [word, cls] = c.state === 'done' ? (c.answeredBy ? ['вы решили', 'y'] : ['сам', '']) : TAG[c.state] || [c.state, 'g'];
        return `<li><time>${esc(hm(Date.parse(c.at)))}</time><span><span class="pl-dtag${cls ? ` is-${cls}` : ''}">${esc(tr(word))}</span><b>${title(c)}</b> ${esc(tr(c.decision))}${c.words ? `<q>${esc(tr(c.words))}</q>` : ''}${c.because ? `<small>${esc(tr(c.because))}</small>` : ''}${c.result ? `<small>${esc(tr(c.result))}</small>` : ''}${c.undo ? btn(`data-dk="undo:${c.id}"`, tr('Вернуть как было')) : ''}</span></li>`;
      };
      return d.feed.length ? `<ul class="pl-dfeed">${d.feed.map(row).join('')}</ul>` : `<p class="pl-dim">${esc(tr('Сегодня решений ещё не было.'))}</p>`;
    }
    /** Строка в красной карточке «Нужны вы»: что с ней делает диспетчер */
    function note(eventId) {
      const d = D();
      const c = d?.on && d.feed.find((x) => x.event === eventId);
      if (!c || ['gone', 'undone'].includes(c.state)) return '';
      return `<p class="pl-dnote">${esc(c.state === 'ask' ? tr('ИИ-диспетчер предлагает: {d}', { d: tr(c.decision) }) : tr('ИИ-диспетчер {t} назад: {d}', { t: ago(Date.parse(c.at)), d: tr(c.decision) }))}</p>`;
    }

    /* ------------------------------------------------------------ Робот на радаре */

    const HOME = [50, 37.5];
    let pos = HOME;
    /** Где на радаре то, чем он занят: метка машины, значок в центре или просто центр */
    function target() {
      const c = busy();
      if (!c) return null;
      const v = c.plate && st.d.fleet.find((x) => x.plate === c.plate);
      const m = v && (st.marks || []).filter((b) => b.v === v.id).sort((a, b) => Boolean(b.label) - Boolean(a.label))[0];
      if (m) return [50 + m.x, 50 - m.y];
      const L = st.d.centre.slice(0, 7);
      const i = L.findIndex((x) => x.items.some((e) => e.id === c.event));
      if (i < 0) return null;
      const a = (-90 + i * 360 / L.length) * Math.PI / 180;
      return [50 + Math.cos(a) * 8, 50 + Math.sin(a) * 8];
    }
    function robot() {
      const box = root()?.querySelector('.pl-scope');
      if (!box) return;
      let bot = box.querySelector('.pl-bot');
      if (!D()?.on) { bot?.remove(); box.querySelector('.pl-bring')?.remove(); return; }
      const at = (el, [x, y]) => { el.style.left = `${x.toFixed(1)}%`; el.style.top = `${y.toFixed(1)}%`; };
      const fresh = !bot;
      if (fresh) {
        box.insertAdjacentHTML('beforeend', `<span class="pl-bring"></span><button type="button" class="pl-bot" data-dk="feed" aria-label="${esc(tr('ИИ-диспетчер: всё, что решил сегодня'))}">${ROBOT}</button>`);
        bot = box.querySelector('.pl-bot');
      }
      const ring = box.querySelector('.pl-bring');
      const to = target();
      const go = () => { pos = to || HOME; at(bot, pos); at(ring, pos); ring.hidden = !to; };
      // Радар перерисован: робот сначала там, где стоял, потом едет
      if (fresh) { at(bot, pos); at(ring, pos); ring.hidden = !to; requestAnimationFrame(() => requestAnimationFrame(go)); } else go();
    }

    /* ------------------------------------------------------------ Ответы */

    const send = (body) => run(async () => { const r = await api('/pult/desk', { body }); st.d.desk = r.desk; if (r.said) say(tr(r.said)); });
    function click(x) {
      const [op, id, i] = x.dk.split(':');
      if (op === 'feed') root().querySelector('.pl-blog')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      else if (op === 'trust') send({ op, kind: id, free: i === '1' });
      else if (op === 'back') send({ op, name: x.dk.slice(5) });
      else send({ op, ...(id ? { id: Number(id) } : {}), ...(i !== undefined ? { i: Number(i) } : {}) });
    }
    function submit(f) {
      const text = f.elements.v.value.trim();
      if (!text) return;
      f.elements.v.blur();
      send({ op: 'words', id: Number(f.dataset.dkOwn), text });
    }
    return { parts: { dhead: head, dseen: seen, dcount: counts, dpower: power, dnow: now, dfeed: feed }, robot, note, click, submit };
  }

  window.STAFF_PULT_DESK = { create };
})();
