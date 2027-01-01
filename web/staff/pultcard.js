/*
 * Карточка объекта на «🧭 Пульте» (эскиз утверждён 01.01.2027): нажал на самолётик, документ, красную строку, переписку,
 * курьера или машину — факты, что предлагаем, кого спросить и что сделать. Из пульта выходить не нужно.
 * Всё, что уходит людям или меняет данные, ждёт 5 секунд: можно отменить. Ответ приходит в эту же карточку.
 * Факты, адресатов, тексты и действия готовит сервер (GET /pult/card), он же всё перепроверяет (POST /pult/card).
 */
(function () {
  'use strict';

  const UNDO_S = 5;
  const WAIT_MS = 5000;   // ждём ответа — смотрим чаще
  const IDLE_MS = 20000;
  const WAY = { work: 'Рабочий телефон', bot: 'Номер бота', telegram: 'Telegram', group: 'В группе, с отметкой @' };
  const LANG = { ru: 'по-русски', en: 'по-английски', th: 'по-тайски', zh: 'по-китайски', group: 'по-тайски и по-английски' };
  // Первое сообщение сотруднику пишет человек с самого телефона: после ответа канал открывается сам
  const HELLO = 'Hi! This is Jet Mobility dispatcher. We will send you work questions here. Please reply OK.\n\nสวัสดีครับ นี่คือศูนย์งาน Jet Mobility เราจะส่งคำถามเรื่องงานทางนี้ กรุณาตอบ OK';
  const ERR = {
    gone: 'Пока карточка была открыта, всё изменилось. Посмотрите ещё раз.', not_found: 'Этого уже нет: вопрос решён.', busy: 'Эта техника на эти дни уже занята.', bad_dates: 'Проверьте даты: конец раньше начала.',
    empty: 'Напишите текст.', fill_blank: 'Впишите вместо ____ технику или выберите её из списка.', channel_closed: 'Личной переписки с этим человеком ещё нет.', not_written: 'Клиент нам не писал: первыми не пишем.',
    no_link: 'WhatsApp сейчас не на связи. Попробуйте через минуту.', send_failed: 'Сообщение не ушло, попробуйте ещё раз.', not_done: 'Не получилось: посмотрите ответ в журнале.', ai_failed: 'ИИ сейчас не отвечает: возьмите готовый текст.'
  };

  function create(ctx) {
    const { api, esc, ago, hm } = ctx;
    // Фраза сервера с подстановками («предоплата 5 000 ฿»): шаблоны приходят вместе с карточкой (server/src/phrase.js)
    let phrases = {};
    const DATES = /(\d{1,2}) (января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)/g;
    const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
    const dayMonth = (m, n, name) => new Intl.DateTimeFormat(window.STAFF_LANG === 'th' ? 'th-TH-u-ca-gregory' : 'en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(Date.UTC(2028, MONTHS.indexOf(name), Number(n)));
    function tr(text, vars) {
      const s = String(text ?? '');
      const plain = window.trRu(s, vars);
      if (vars || plain !== s || window.STAFF_LANG === 'ru' || !/[а-яё]/i.test(s)) return plain;
      const p = phrases[s];
      if (p) return window.trRu(p[0], Object.fromEntries(p[1].map((v, i) => [i, tr(v)])));
      if (s.includes(', ')) return s.split(', ').map((x) => tr(x)).join(', ');
      return s.replace(DATES, dayMonth);
    }
    let c = null;       // открытая карточка: ref, d (ответ сервера), to, channel, key, text, act, values, tell, own
    let order = null;   // то, что уйдёт через 5 секунд
    let note = '';

    const btn = (attrs, text, cls = '') => `<button type="button" ${attrs}${cls ? ` class="${cls}"` : ''}>${esc(text)}</button>`;
    const node = () => document.getElementById('pult-card');
    function box() {
      let d = node();
      if (d) return d;
      d = document.createElement('dialog');
      d.id = 'pult-card';
      d.className = 'pult pc';
      d.innerHTML = '<div data-pc="head"></div><p class="pl-note" data-pc="note" role="status"></p><div class="pc-desk"><div data-pc="facts"></div><div><div data-pc="ask"></div><div data-pc="feed" aria-live="polite"></div><div data-pc="acts"></div></div></div>';
      d.addEventListener('click', (e) => { if (e.target === d) d.close(); else onClick(e); });
      d.addEventListener('input', onInput);
      d.addEventListener('change', onInput);
      d.addEventListener('close', () => { c = null; note = ''; });
      document.body.append(d);
      return d;
    }

    /* ------------------------------------------------------------ Загрузка */

    const query = (ref) => new URLSearchParams(Object.entries(ref).filter(([, v]) => v !== null && v !== undefined && v !== '')).toString();
    async function open(ref) {
      const d = box();
      c = { ref, d: null, drawn: {}, at: Date.now(), to: null, channel: null, key: null, text: '', own: false, act: null, values: {}, tell: '', tellOwn: false, all: false };
      note = '';
      paint();
      if (!d.open) d.showModal();
      d.scrollTop = 0;
      await load(true);
    }
    async function load(first = false) {
      const me = c;
      if (!me || me.loading) return;
      me.loading = true;
      me.at = Date.now();
      try {
        const got = await api(`/pult/card?${query(me.ref)}`);
        if (c === me) take(got, first);
      } catch (err) {
        if (c === me && first) { me.err = tr(ERR[err?.code] || 'Не загрузилось. Закройте и нажмите ещё раз.'); }
      }
      me.loading = false;
      paint();
    }
    /** Новые данные: выбор человека и набранный текст остаются */
    function take(d, first = false) {
      c.d = d;
      phrases = { ...(first ? {} : phrases), ...d.phrases };
      if (!who() && d.ask.length) pickWho(d.ask.find((t) => t.best && t.texts.length) || d.ask[0]);
      else if (first) fillText();
      if (c.act && !d.acts.some((a) => a.id === c.act)) c.act = null;
    }
    const who = () => c.d?.ask.find((t) => t.id === c.to) || null;
    const textOf = (t) => t?.texts.find((x) => x.key === c.key) || null;
    function pickWho(t, key = null) {
      c.to = t.id;
      c.channel = t.best || t.channels[0]?.id || null;
      const keep = key || c.key;
      c.key = t.texts.some((x) => x.key === keep) ? keep : t.texts[0]?.key || null;
      c.own = false;
      fillText();
    }
    function fillText() { if (!c.own) c.text = textOf(who())?.ru || ''; }

    /* ------------------------------------------------------------ Части */

    const tone = (x) => (x ? ` class="is-${x}"` : '');
    function head() {
      const d = c.d;
      const x = btn('data-pc-close', '✕', 'pc-x');
      if (!d) return `<header class="pc-top is-plain"><div><h2>${esc(c.err || tr('Загружаю…'))}</h2></div>${x}</header>`;
      const photo = d.photo ? `<img src="${esc(d.photo)}" alt="">` : '';
      return `<header class="pc-top${photo ? '' : ' is-plain'}">${photo}<div><h2>${esc(tr(d.title))}</h2><p class="pl-dim">${esc(tr(d.sub || ''))}</p></div>${x}</header>`;
    }
    function client(p) {
      const last = p.last ? `<p class="pc-last"><b>${esc(p.last.client ? tr('Клиент') : tr('Мы'))}, ${esc(tr(p.last.ago))}</b>${esc(String(p.last.text || '').slice(0, 260))}</p>` : '';
      return `<div class="pc-cl${p.tone ? ` is-${p.tone}` : ''}"><b>${esc(tr(p.name))}</b><span>${esc([p.state, p.dates].filter(Boolean).map((t) => tr(t)).join(', '))}</span>${p.paid ? `<span class="pc-paid">${esc(tr(p.paid))}</span>` : ''}${p.how ? `<span class="pl-dim">${esc(tr(p.how))}</span>` : ''}<span class="pl-dim">${esc(tr(p.way || 'переписки нет'))}</span>${last}
        <div class="pl-acts">${p.chat ? btn(`data-pc-chat="${esc(p.chat)}"`, tr('Переписка')) : ''}${p.deal ? btn(`data-pc-deal="${p.deal}"`, tr('Бронь')) : ''}${p.request ? btn(`data-pc-req="${p.request}"`, tr('Заявка {n}', { n: p.request })) : ''}</div></div>`;
    }
    function facts() {
      const d = c.d;
      if (!d) return '';
      const list = d.facts.length ? `<dl class="pc-facts">${d.facts.map(([k, v, t]) => `<div${tone(t)}><dt>${esc(tr(k))}</dt><dd>${esc(tr(v))}</dd></div>`).join('')}</dl>` : '';
      const more = [d.open.vehicle ? btn(`data-pc-car="${esc(d.open.vehicle)}"`, tr('Вся карточка техники')) : '', !d.clients.length && d.open.chat ? btn(`data-pc-chat="${esc(d.open.chat)}"`, tr('Переписка')) : '', !d.clients.length && d.open.request ? btn(`data-pc-req="${d.open.request}"`, tr('Заявка {n}', { n: d.open.request })) : ''].join('');
      const pick = d.kind === 'give' ? `<label class="pc-pick">${esc(tr('Техника, если вопрос о ней'))}<select data-pc-vehicle><option value="">${esc(tr('не выбрана'))}</option>${ctx.cars().map((v) => `<option value="${v.id}"${v.id === d.vehicleId ? ' selected' : ''}>${esc(`${v.model} ${v.plate}`)}</option>`).join('')}</select></label>` : '';
      const said = d.said?.length ? `<div class="pc-said">${d.said.map((m) => `<p class="pc-last${m.client ? ' is-cl' : ''}"><b>${esc(m.client ? tr('Клиент') : tr('Мы'))}, ${esc(tr(m.ago))}</b>${esc(m.text)}</p>`).join('')}</div>` : '';
      return `${d.clients.length ? `<div class="pc-two${d.clients.length > 1 ? ' is-two' : ''}">${d.clients.map(client).join('')}</div>` : ''}${d.quote ? `<p class="pc-quote">${esc(d.quote)}</p>` : ''}${list}${said}${d.advice ? `<p class="pc-rec"><b>${esc(tr(d.kind === 'give' ? 'Как лучше.' : 'Предлагаю.'))}</b> ${esc(tr(d.advice))}</p>` : ''}${pick}${more ? `<div class="pl-acts">${more}</div>` : ''}`;
    }

    const STATE = { open: ['можно писать', 'ok'], closed: ['переписки ещё нет', 'warn'], wait: ['ждём привязку телефона', 'warn'], off: ['нет связи', 'bad'] };
    const whoState = (t) => (t.best ? (t.type === 'person' && t.best === 'group' ? ['только через группу', 'warn'] : STATE.open) : t.channels.length ? STATE[t.channels[0].state] : ['нам не писал', 'bad']);
    function ask() {
      const d = c.d;
      if (!d || !d.ask.length) return '';
      const t = who();
      const people = d.ask.map((x) => { const [s, k] = whoState(x); return `<button type="button" data-pc-who="${esc(x.id)}" aria-pressed="${x.id === c.to}">${esc(tr(x.name))}<small>${esc(tr(x.sub || ''))}</small><small class="is-${k}">${esc(tr(s))}</small></button>`; }).join('');
      if (!t) return `<h3>${esc(tr('Спросить'))}</h3><div class="pc-who">${people}</div>`;
      const ways = t.channels.map((x) => `<button type="button" data-pc-way="${x.id}" aria-pressed="${x.id === c.channel}"${x.state === 'off' ? ' disabled' : ''}>${esc(tr(WAY[x.id]))}${x.state === 'open' ? '' : `<small>${esc(tr(STATE[x.state][0]))}</small>`}</button>`).join('');
      const now = t.channels.find((x) => x.id === c.channel);
      const pick = `<h3>${esc(tr('Спросить'))}</h3><div class="pc-who">${people}</div>${t.channels.length ? `<div class="pc-how"><span class="pl-dim">${esc(tr('Как отправить'))}</span>${ways}</div>` : ''}`;
      if (!now) return `${pick}<p class="pc-stop">${esc(tr(t.type === 'client' ? 'Этот клиент нам не писал, первыми не пишем: WhatsApp может заблокировать номер. Телефон есть в брони.' : 'У этого человека нет номера WhatsApp в «Доступах».'))}</p>`;
      if (now.state === 'closed' || now.state === 'wait') {
        return `${pick}<div class="pc-stop"><p>${esc(now.state === 'wait' ? tr('Рабочий телефон ещё не привязан: «Модули» → «Рабочий телефон».') : tr('Личной переписки с этим человеком ещё нет. Отправьте этот текст сами, с телефона «{way}». Когда человек ответит, вопросы будут уходить отсюда.', { way: tr(WAY[c.channel]) }))}</p>${now.state === 'closed' ? `<textarea readonly rows="4" data-pc-hello>${esc(HELLO)}</textarea>` : ''}
          <div class="pl-acts">${now.state === 'closed' ? btn('data-pc-copy="hello"', c.copied === 'hello' ? tr('Скопировано') : tr('Скопировать текст'), 'pl-go') : ''}${t.channels.some((x) => x.id === 'group' && x.state === 'open') ? btn('data-pc-way="group"', tr('Пока спросить в группе')) : ''}</div></div>`;
      }
      const ready = textOf(t);
      const themes = t.texts.length > 1 ? `<div class="pc-how">${t.texts.map((x) => btn(`data-pc-text="${esc(x.key)}" aria-pressed="${x.key === c.key && !c.own}"`, tr(x.title))).join('')}</div>` : '';
      const lang = c.channel === 'group' ? 'group' : t.lang;
      const late = d.off && t.type !== 'client' ? `<p class="pc-late">${esc(tr(d.off === 'day' ? 'Сегодня офис закрыт: ответ может прийти только завтра.' : 'Рабочий день закончился: ответ может прийти только утром.'))}</p>` : '';
      const out = c.own ? tr('Переведу и отправлю {lang}.', { lang: tr(LANG[lang] || LANG.en) }) : ready && ready.out !== ready.ru && !(c.channel === 'group' && t.type === 'person') ? ready.out : lang === 'ru' ? '' : tr('Уйдёт {lang}.', { lang: tr(LANG[lang] || LANG.en) });
      return `${pick}${themes}<textarea rows="3" maxlength="900" data-pc-say aria-label="${esc(tr('Текст вопроса'))}">${esc(c.text)}</textarea><p class="pc-out" data-pc-out>${esc(out)}</p>${late}
        <div class="pl-acts">${order ? '' : btn('data-pc-send', tr('Отправить'), 'pl-go')}${btn('data-pc-copy="text"', c.copied === 'text' ? tr('Скопировано') : tr('Скопировать'))}</div>`;
    }

    const TASK = { wait: 'Ждём ответ', answered: 'Ответили', taken: 'Взяли', no: 'Отказ', done: 'Закрыто', off: 'Больше не ждём' };
    function feed() {
      const d = c.d;
      const o = order && order.card === c ? `<div class="pc-msg is-order"><b>${esc(order.title)}</b><p>${esc(order.text)}</p><small>${esc(order.left > 0 ? tr('через {n} с', { n: order.left }) : tr('отправляю…'))}</small>${order.left > 0 ? btn('data-pc-undo-send', tr('Отменить')) : ''}</div>` : '';
      if (!d) return o;
      const one = (t) => {
        const a = t.answer;
        const body = `<div class="pc-msg"><b>${esc(tr('Вы'))} → ${esc(tr(t.name || 'Группа'))}</b><p>${esc(t.ru || t.text)}</p><small>${esc(`${hm(Date.parse(t.at))}, ${tr(WAY[t.channel] || '')}`)}</small></div>`;
        const ans = a ? `<div class="pc-msg is-ans"><b>${esc(tr(a.by || t.name))}</b><p>${esc(a.ru || a.text)}</p>${a.ru ? `<p class="pl-dim">${esc(a.text)}</p>` : ''}${a.photo ? `<img src="${esc(a.photo)}" data-zoom="1" alt="${esc(tr('Фото из ответа'))}">` : ''}<small>${esc(hm(Date.parse(a.at)))}</small></div>` : '';
        const wait = t.open ? `<p class="pc-wait${t.red ? ' is-red' : ''}">${esc(t.red ? tr('Ответа нет {t}. Спросите другого.', { t: ago(Date.parse(t.at)) }) : t.passed ? tr('Ответа нет, спросили ещё: {name}.', { name: t.passed.to }) : tr(t.target === 'client' ? 'Ждём ответ клиента, {t}.' : 'Ждём ответ, {t}. Через 30 минут спросим запасного.', { t: ago(Date.parse(t.at)) }))}${btn(`data-pc-off="${t.id}"`, tr('Больше не ждать'))}</p>` : '';
        return body + ans + wait;
      };
      const done = d.done.map((x) => `<div class="pc-msg is-done"><b>${esc(tr(x.undone ? 'Вернули' : 'Сделано'))}</b><p>${esc(tr(x.title))}</p><small>${esc([hm(Date.parse(x.at)), x.by].filter(Boolean).join(', '))}</small>${x.undo && !x.undone ? btn(`data-pc-back="${x.id}"`, tr('Вернуть как было')) : ''}</div>`).join('');
      const list = d.asked.filter((t) => t.state !== 'off');
      const shown = c.all ? list : list.slice(-4);
      return o + (shown.length || done ? `<div class="pc-feed">${shown.map(one).join('')}${done}</div>` : '') + (list.length > shown.length ? btn('data-pc-all', tr('Раньше спрашивали: {n}', { n: list.length - shown.length })) : '');
    }

    const tellOf = (a) => (a.text ? (a.text.by && a.text.map?.[c.values[a.text.by]]) || a.text : null);
    function acts() {
      const d = c.d;
      if (!d || !d.acts.length) return '';
      const a = d.acts.find((x) => x.id === c.act);
      const title = `<h3>${esc(tr('Сделать'))}</h3>`;
      if (!a) return `${title}<div class="pl-acts pc-acts">${d.acts.map((x) => btn(`data-pc-act="${esc(x.id)}"${order ? ' disabled' : ''}`, tr(x.label), x.tone === 'go' ? 'pl-go' : x.tone === 'bad' ? 'pl-stop' : '')).join('')}</div>`;
      const field = (f) => {
        const v = c.values[f.name] ?? f.value ?? '';
        const input = f.type === 'select' ? `<select data-pc-field="${esc(f.name)}">${(f.options || []).map(([id, t]) => `<option value="${esc(String(id))}"${String(id) === String(v) ? ' selected' : ''}>${esc(tr(t))}</option>`).join('')}</select>`
          : `<input data-pc-field="${esc(f.name)}" type="${f.type === 'date' ? 'date' : 'text'}" value="${esc(String(v))}" autocomplete="off">`;
        return `<label class="pc-pick">${esc(tr(f.label))}${input}</label>`;
      };
      const t = tellOf(a);
      const does = (a.does || []).length ? `<b>${esc(tr('Что произойдёт'))}</b><ul>${a.does.map((x) => `<li>${esc(tr(x))}</li>`).join('')}</ul>` : '';
      const say = t ? `<label class="pc-pick">${esc(tr('Клиенту, {way}', { way: tr(a.text.way) }))}<textarea rows="3" maxlength="900" data-pc-tell>${esc(c.tellOwn ? c.tell : t.ru)}</textarea></label><p class="pc-out" data-pc-tellout>${esc(c.tellOwn ? tr('Переведу и отправлю {lang}.', { lang: tr(LANG[a.text.lang] || LANG.en) }) : t.out === t.ru ? '' : t.out)}</p>` : '';
      const go = t ? btn('data-pc-do="tell"', tr('Сделать и написать клиенту'), 'pl-go') + btn('data-pc-do="only"', tr('Сделать без сообщения')) : btn('data-pc-do="only"', tr(a.label), a.tone === 'bad' ? 'pl-stop' : 'pl-go');
      return `${title}<div class="pc-will"><h4>${esc(tr(a.label))}</h4>${(a.fields || []).map(field).join('')}${does}${say}<div class="pl-acts">${order ? '' : go}${btn('data-pc-noact', tr('Назад'))}</div></div>`;
    }

    /* ------------------------------------------------------------ Экран */

    const PARTS = { head, facts, ask, feed, acts };
    function paint(only = null) {
      const d = node();
      if (!d || !c) return;
      const n = d.querySelector('[data-pc="note"]');
      if (n.textContent !== note) n.textContent = note;
      for (const [k, fn] of Object.entries(PARTS)) {
        if (only && !only.includes(k)) continue;
        const part = d.querySelector(`[data-pc="${k}"]`);
        const on = document.activeElement;
        // Человек печатает или выбирает: обновление не стирает
        if (!only && part.contains(on) && /^(INPUT|TEXTAREA|SELECT)$/.test(on.tagName) && !on.readOnly) continue;
        const html = fn();
        if (c.drawn[k] === html) continue;
        c.drawn[k] = html;
        part.innerHTML = html;
      }
    }
    function say(text) {
      note = text;
      if (!c) ctx.say(text);
      paint(['head']);
      setTimeout(() => { if (note === text) { note = ''; paint(['head']); } }, 7000);
    }

    /* ------------------------------------------------------------ Отправить и сделать */

    function plan(body, title, text, done) {
      if (order) return;
      order = { card: c, ref: c.ref, body, title, text, done, left: UNDO_S };
      paint(['ask', 'feed', 'acts']);
      node().querySelector('.is-order')?.scrollIntoView({ block: 'nearest' });
    }
    async function post(ref, body) {
      const r = await api('/pult/card', { body: { ref, ...body } });
      phrases = { ...phrases, ...r.phrases };
      ctx.changed();
      return r;
    }
    async function sendNow() {
      const o = order;
      const here = () => c && c === o.card;
      try {
        const r = await post(o.ref, o.body);
        if (here()) { c.act = null; c.values = {}; c.tellOwn = false; if (o.body.ask) { c.own = false; fillText(); } take(r.card); }
        say(r.told === false ? tr('Сделано, но сообщение клиенту не ушло. Напишите ему отдельно.') : o.done(r));
      } catch (err) { say(tr(ERR[err?.code] || 'Не получилось, попробуйте ещё раз')); if (here()) load(); }
      if (order === o) order = null;
      paint(['facts', 'ask', 'feed', 'acts']);
    }
    async function now(body, done) {
      if (!c || c.busy) return;
      const me = c;
      me.busy = true;
      try { const r = await post(me.ref, body); if (c === me) take(r.card); say(typeof done === 'function' ? done(r) : done || tr(r.title || 'Сделано')); } catch (err) { say(tr(ERR[err?.code] || 'Не получилось, попробуйте ещё раз')); }
      me.busy = false;
      paint(['facts', 'ask', 'feed', 'acts']);
    }
    function send() {
      const t = who();
      const text = c.text.trim();
      if (!t || !text) return say(tr(ERR.empty));
      if (text.includes('____')) return say(tr(ERR.fill_blank));
      return plan({ ask: { to: t.id, channel: c.channel, text, task: Boolean(!c.own && textOf(t)?.task) || (c.own && Boolean(textOf(t)?.task)) } }, `${tr('Вы')} → ${tr(t.name)}`, text, () => tr('Отправлено. Ответ появится здесь и на пульте.'));
    }
    function act(id) {
      const a = c.d.acts.find((x) => x.id === id);
      if (!a || order) return;
      if (a.go?.chat) { close(); ctx.openChat({ key: a.go.chat }); return; }
      if (a.form) { close(); ctx.openOp(a.form.kind, a.form.prefill || {}); return; }
      // Готовый вопрос: выбираем человека и текст, остаётся нажать «Отправить»
      if (a.focus) {
        const t = c.d.ask.find((x) => x.id === a.focus.to) || c.d.ask.find((x) => x.id.startsWith(a.focus.to));
        if (t) { c.own = false; pickWho(t, a.focus.key); paint(['ask']); node().querySelector('[data-pc="ask"]').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
        return;
      }
      if (a.quick) { plan({ act: a.id, values: {} }, tr(a.label), (a.does || []).map((x) => tr(x)).join(' '), (r) => tr(r.title || 'Сделано')); return; }
      c.act = id;
      c.values = Object.fromEntries((a.fields || []).map((f) => [f.name, f.value ?? f.options?.[0]?.[0] ?? '']));
      c.tellOwn = false;
      paint(['acts']);
      node().querySelector('.pc-will')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    function perform(tell) {
      const a = c.d.acts.find((x) => x.id === c.act);
      if (!a) return;
      const t = tell ? tellOf(a) : null;
      const text = t ? (c.tellOwn ? c.tell.trim() : t.ru) : '';
      plan({ act: a.id, values: c.values, tell, ...(t ? { text } : {}) }, tr(a.label), text || (a.does || []).map((x) => tr(x)).join(' '), (r) => tr(r.title || 'Сделано'));
    }
    async function copy(what) {
      const text = what === 'hello' ? HELLO : c.text;
      try { await navigator.clipboard.writeText(text); } catch { const area = node().querySelector(what === 'hello' ? '[data-pc-hello]' : '[data-pc-say]'); area?.select(); document.execCommand?.('copy'); }
      const me = c;
      me.copied = what;
      paint(['ask']);
      setTimeout(() => { if (c === me) { me.copied = null; paint(['ask']); } }, 2500);
    }
    const close = () => node()?.close();

    function onClick(event) {
      const b = event.target.closest('button');
      if (!b || !c) return;
      const x = b.dataset;
      if ('pcClose' in x) return close();
      if ('pcUndoSend' in x) { order = null; return paint(['ask', 'feed', 'acts']); }
      if (!c.d) return;
      if (x.pcWho) { pickWho(c.d.ask.find((t) => t.id === x.pcWho)); paint(['ask']); }
      else if (x.pcWay) { c.channel = x.pcWay; paint(['ask']); }
      else if (x.pcText) { c.key = x.pcText; c.own = false; fillText(); paint(['ask']); }
      else if ('pcSend' in x) send();
      else if (x.pcCopy) copy(x.pcCopy);
      else if (x.pcAct) act(x.pcAct);
      else if ('pcNoact' in x) { c.act = null; paint(['acts']); }
      else if (x.pcDo) perform(x.pcDo === 'tell');
      else if (x.pcBack) now({ undo: Number(x.pcBack) }, (r) => tr(r.warned ? 'Вернули как было. Клиенту уже написали о перемене: сообщите ему, что всё по-прежнему.' : 'Вернули как было'));
      else if (x.pcOff) now({ close: Number(x.pcOff) }, tr('Больше не ждём'));
      else if ('pcAll' in x) { c.all = true; paint(['feed']); }
      else if (x.pcChat) { close(); ctx.openChat({ key: x.pcChat }); }
      else if (x.pcReq) { close(); ctx.openRequest(Number(x.pcReq)); }
      else if (x.pcDeal) { close(); ctx.openDeal(Number(x.pcDeal)); }
      else if (x.pcCar) { close(); ctx.openVehicle(x.pcCar); }
    }
    function onInput(event) {
      const f = event.target;
      if (!c?.d) return;
      const out = (sel, lang) => { const p = node().querySelector(sel); if (p) p.textContent = tr('Переведу и отправлю {lang}.', { lang: tr(LANG[lang] || LANG.en) }); };
      if ('pcSay' in f.dataset) {
        c.text = f.value;
        if (!c.own) { c.own = true; out('[data-pc-out]', c.channel === 'group' ? 'group' : who()?.lang); node().querySelectorAll('[data-pc-text]').forEach((b) => b.setAttribute('aria-pressed', 'false')); }
      } else if ('pcTell' in f.dataset) {
        c.tell = f.value;
        if (!c.tellOwn) { c.tellOwn = true; out('[data-pc-tellout]', c.d.acts.find((a) => a.id === c.act)?.text?.lang); }
      } else if (f.dataset.pcField) {
        c.values[f.dataset.pcField] = f.value;
        // Выбрали другую технику или дату — текст клиенту меняется вместе с ней
        if (event.type === 'change' && f.tagName === 'SELECT' && !c.tellOwn) paint(['acts']);
      } else if ('pcVehicle' in f.dataset && event.type === 'change') {
        c.ref = { give: 1, v: f.value || null };
        c.own = false;
        load(true);
      }
    }

    /** Раз в секунду из пульта: отсчёт отмены и свежие ответы */
    function tick() {
      if (order && order.left > 0) { order.left -= 1; if (order.left === 0) sendNow(); }
      if (!c || !node()?.open) return;
      paint(['feed']);
      const waits = c.d?.asked.some((t) => t.open);
      if (c.d && Date.now() - c.at > (waits ? WAIT_MS : IDLE_MS)) load();
    }
    return { open, tick, pending: () => (order && !(c && c === order.card) ? order : null), cancel: () => { order = null; } };
  }

  window.STAFF_PULT_CARD = { create };
})();
