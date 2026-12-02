/*
 * «Помощник» — помощник сотрудников: кнопка на каждой вкладке и окно-чат.
 * Строка ввода — как у переписки с клиентом: ＋ фото (скриншот) · текст · 🎙 (зажмите и
 * говорите) · ↑. На телефоне окно на весь экран и строка ввода сверху (новые ответы сразу
 * под ней), на компьютере — снизу. Отвечает по данным портала в рамках роли; ставит
 * внутренние заявки, создаёт тикеты — ссылки на них появляются под ответом.
 */
(function () {
  'use strict';

  const SUGGEST = ['as.s.tomorrow', 'as.s.free', 'as.s.mine', 'as.s.task', 'as.s.bug'];

  function create(ctx) {
    const { api, t, esc } = ctx;
    const st = { messages: null, ready: true, reason: null, busy: false, image: null, msg: null, loaded: false };
    const phone = () => window.matchMedia('(max-width: 720px)').matches;
    const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;

    /* ------------------------------------------------------- Кнопка */

    /**
     * Помощник на экране — по личной настройке сотрудника:
     *   'button' — кнопка ✨ в стопке справа внизу (над «＋ Операция»), её ставит staff.js в dock;
     *   'bar'    — строка ввода всегда внизу экрана по центру: ＋ · «Зажмите и говорите» · 🎙 · ↑.
     * Возвращает кнопку для стопки (или null, если выбрана строка).
     */
    function renderButton() {
      // Другой сотрудник вошёл (или вышел) — его разговор свой, прежний не показываем
      const who = ctx.user();
      if (who !== st.who) {
        Object.assign(st, { who, messages: null, loaded: false, image: null, msg: null, busy: false });
        document.getElementById('as-dialog')?.remove();
      }
      const barMode = ctx.signedIn() && ctx.mode() === 'bar';
      document.body.classList.toggle('as-barmode', barMode);
      renderBar(barMode);
      if (!ctx.signedIn() || barMode) return null;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'as-fab';
      btn.className = 'dock-btn as-fab';
      btn.addEventListener('click', open);
      btn.innerHTML = `✨ <span class="dock-btn__label">${esc(t('as.title'))}</span>`;
      btn.setAttribute('aria-label', t('as.title'));
      return btn;
    }

    /** Строка помощника внизу экрана (вид «строка»): пишете или говорите — ответ откроется в окне помощника */
    function renderBar(show) {
      let el = document.getElementById('as-dockbar');
      if (!show) { el?.remove(); return; }
      if (el) return;
      el = document.createElement('div');
      el.id = 'as-dockbar';
      el.className = 'as-dockbar';
      el.innerHTML = `<form class="bt-bar as-dockbar__bar" data-as-dock autocomplete="off">
          <label class="bt-round bt-round--plus" title="${esc(t('bt.photo'))}" aria-label="${esc(t('bt.photo'))}">＋<input type="file" accept="image/*" data-as-photo hidden></label>
          <textarea class="bt-bar__text" name="text" rows="1" placeholder="${esc(t(Rec ? 'bt.mic' : 'as.placeholder'))}" aria-label="${esc(t('as.title'))}"></textarea>
          ${Rec ? `<button type="button" class="bt-round bt-round--mic" data-as-mic aria-label="${esc(t('bt.mic'))}" title="${esc(t('bt.mic'))}">🎙</button>` : ''}
          <button type="submit" class="bt-round bt-round--send" aria-label="${esc(t('bt.send'))}" disabled>↑</button>
        </form>
        <div class="as-dockbar__chip" data-as-dockchip hidden></div>`;
      document.body.appendChild(el);
      const ta = el.querySelector('.bt-bar__text');
      const sendBtn = el.querySelector('[type=submit]');
      const sync = () => { grow(ta); sendBtn.disabled = !ta.value.trim() && !st.image; };
      el.addEventListener('input', sync);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !phone() && e.target === ta) { e.preventDefault(); el.querySelector('form').requestSubmit(); }
      });
      el.addEventListener('submit', (e) => {
        e.preventDefault();
        const text = ta.value.trim();
        if (!text && !st.image) return;
        ta.value = '';
        sync();
        // Вопрос — в окне помощника (там и ответ, и весь разговор)
        open().then(() => send(text)).finally(() => showChip());
      });
      el.addEventListener('change', async (e) => { await onPhoto(e, { repaint: false }); showChip(); sync(); });
      el.addEventListener('click', (e) => { if (e.target.closest('[data-as-chipdrop]')) { st.image = null; showChip(); sync(); } });
      bindMic(el);
    }

    /** Под строкой: прикреплённый скриншот (или ошибка) */
    function showChip() {
      const chip = document.querySelector('#as-dockbar [data-as-dockchip]');
      if (!chip) return;
      const text = st.image ? `📷 ${esc(st.image.name)} <button type="button" class="link" data-as-chipdrop>${esc(t('bt.remove'))}</button>` : st.msg ? `<span class="md-status is-${st.msg.kind}">${esc(st.msg.text)}</span>` : '';
      chip.innerHTML = text;
      chip.hidden = !text;
    }

    /* --------------------------------------------------------- Окно */

    function dialogEl() {
      let dlg = document.getElementById('as-dialog');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'as-dialog';
        dlg.className = 'sheet bt-sheet as-sheet';
        document.body.append(dlg);
        dlg.addEventListener('click', onClick);
        dlg.addEventListener('submit', onSubmit);
        dlg.addEventListener('input', (e) => { const ta = e.target.closest('.bt-bar__text'); if (ta) grow(ta); });
        dlg.addEventListener('keydown', (e) => {
          // Enter — отправить, Shift+Enter — новая строка (на компьютере)
          if (e.key === 'Enter' && !e.shiftKey && !phone() && e.target.closest('.bt-bar__text')) { e.preventDefault(); e.target.form?.requestSubmit(); }
        });
        dlg.addEventListener('change', onPhoto);
        bindMic(dlg);
      }
      return dlg;
    }

    const textHtml = (s) => esc(s).replace(/\n/g, '<br>');

    function doneLinks(done) {
      if (!done?.length) return '';
      return `<div class="as-done">${done.map((d) => (d.type === 'task' ? `<button type="button" class="chip" data-as-go="requests">🗂 ${esc(t('as.task', { id: d.id }))}</button>`
        : d.type === 'ticket' ? `<button type="button" class="chip" data-as-go="tickets">🐞 ${esc(t('as.ticket', { id: d.id }))}</button>`
          : d.type === 'request_comment' ? `<button type="button" class="chip" data-as-go="requests">💬 ${esc(t('as.comment', { id: d.id }))}</button>` : '')).join('')}</div>`;
    }

    function bubbles() {
      const list = st.messages || [];
      const items = list.map((m) => `<div class="bt-msg as-msg as-msg--${m.role}">
          <div class="bt-msg__text">${m.image ? '📷 ' : ''}${textHtml(m.text)}</div>${m.role === 'assistant' ? doneLinks(m.done) : ''}</div>`);
      if (st.busy) items.push(`<div class="bt-msg as-msg as-msg--assistant as-msg--busy"><div class="bt-msg__text">${esc(t('as.thinking'))}<span class="as-dots"><i></i><i></i><i></i></span></div></div>`);
      if (!list.length && !st.busy) {
        return `<div class="as-hello"><p><b>✨ ${esc(t('as.hello'))}</b></p><p class="muted">${esc(t('as.helloTip'))}</p>
          <div class="as-suggest">${SUGGEST.map((k) => `<button type="button" class="chip" data-as-say="${esc(t(k))}">${esc(t(k))}</button>`).join('')}</div></div>`;
      }
      return (phone() ? items.reverse() : items).join('');
    }

    function bar() {
      if (!st.ready) return `<p class="md-status is-error bt-nowrite">${esc(t(st.reason === 'ai_limit' ? 'as.limit' : 'as.noKey'))}</p>`;
      return `<form class="bt-bar" data-as-form autocomplete="off">
          <label class="bt-round bt-round--plus" title="${esc(t('bt.photo'))}" aria-label="${esc(t('bt.photo'))}">＋<input type="file" accept="image/*" data-as-photo hidden></label>
          <textarea class="bt-bar__text" name="text" rows="1" placeholder="${esc(t(Rec ? 'as.placeholderMic' : 'as.placeholder'))}"></textarea>
          ${Rec ? `<button type="button" class="bt-round bt-round--mic" data-as-mic aria-label="${esc(t('bt.mic'))}" title="${esc(t('bt.mic'))}">🎙</button>` : ''}
          <button type="submit" class="bt-round bt-round--send" aria-label="${esc(t('bt.send'))}"${st.busy ? ' disabled' : ''}>↑</button>
        </form>
        <div class="bt-bar__note">${st.image ? `📷 ${esc(st.image.name)} <button type="button" class="link" data-as-photo-drop>${esc(t('bt.remove'))}</button>` : `<span class="muted jr-small">${esc(t('as.note'))}</span>`}
          ${st.msg ? `<span class="md-status is-${st.msg.kind}">${esc(st.msg.text)}</span>` : ''}</div>`;
    }

    function paint({ keepBar = false } = {}) {
      const dlg = dialogEl();
      if (!dlg.querySelector('.bt-sheet__body')) {
        dlg.innerHTML = `<div class="sheet__body bt-sheet__body">
          <div class="sheet__head as-head"><div><h2>✨ ${esc(t('as.title'))}</h2><div class="muted jr-small">${esc(t('as.sub'))}</div>
              <div class="as-mode">${esc(t('as.modeLabel'))} <button type="button" class="link" data-as-mode="${ctx.mode() === 'bar' ? 'button' : 'bar'}">${esc(t(ctx.mode() === 'bar' ? 'as.modeToButton' : 'as.modeToBar'))}</button></div></div>
            <div class="bt-head__btns"><button type="button" class="btn btn--small" data-as-clear>${esc(t('as.new'))}</button>
            <button type="button" class="icon-btn icon-btn--plain" data-as-close aria-label="${esc(t('bt.close'))}">×</button></div></div>
          <div class="bt-msgs as-msgs" data-as-msgs></div><div class="bt-barbox" data-as-bar></div></div>`;
      }
      const barBox = dlg.querySelector('[data-as-bar]');
      const ta = barBox.querySelector('.bt-bar__text');
      const typed = ta?.value || '';
      const focused = Boolean(ta && document.activeElement === ta);
      if (!keepBar || !ta) {
        barBox.innerHTML = bar();
        const fresh = barBox.querySelector('.bt-bar__text');
        if (fresh) { fresh.value = typed; grow(fresh); if (focused) fresh.focus(); }
      } else {
        const sendBtn = barBox.querySelector('[type=submit]');
        if (sendBtn) sendBtn.disabled = st.busy;
      }
      const box = dlg.querySelector('[data-as-msgs]');
      box.innerHTML = st.messages === null ? `<p class="muted bt-empty">${esc(t('app.loading'))}</p>` : bubbles();
      box.scrollTop = phone() ? 0 : box.scrollHeight;
    }

    function grow(ta) {
      ta.style.height = 'auto';
      if (ta.value) ta.style.height = `${Math.min(160, ta.scrollHeight)}px`;
    }

    async function open() {
      const dlg = dialogEl();
      paint();
      if (!dlg.open) dlg.showModal();
      if (!phone()) dlg.querySelector('.bt-bar__text')?.focus();
      if (!st.loaded) {
        try {
          const r = await api('/assistant');
          Object.assign(st, { messages: r.messages, ready: r.ready, reason: r.reason, loaded: true });
        } catch { st.messages = []; }
        paint();
      }
    }

    async function send(text) {
      if (st.busy || (!text && !st.image)) return;
      const image = st.image;
      st.messages = [...(st.messages || []), { role: 'user', text: text || '📷', image: Boolean(image), at: new Date().toISOString() }];
      st.busy = true;
      st.image = null;
      st.msg = null;
      const dlg = dialogEl();
      const ta = dlg.querySelector('.bt-bar__text');
      if (ta) { ta.value = ''; grow(ta); }
      paint();
      try {
        const r = await api('/assistant/ask', { body: { text, image: image?.data || null, tab: ctx.tab() } });
        st.messages = r.messages;
        // Поставил заявку или комментарий — обновить вкладку «Заявки»
        if (r.done?.length) ctx.reload();
      } catch (err) {
        st.messages = st.messages.slice(0, -1);
        if (ta && !ta.value) ta.value = text;
        if (image) st.image = image;
        st.msg = { kind: 'error', text: t(err.code === 'too_many_requests' ? 'as.tooMany' : err.code === 'ai_limit' ? 'as.limit' : err.code === 'ai_no_key' ? 'as.noKey' : 'as.failed') };
      }
      st.busy = false;
      paint();
    }

    /* ------------------------------------------------------- События */

    function onClick(event) {
      const el = event.target;
      if (el.closest('[data-as-close]')) { dialogEl().close(); return; }
      const mode = el.closest('[data-as-mode]');
      if (mode) {
        // Свой вид: кнопка ✨ или строка внизу экрана (сохраняется на сервере — так же на телефоне и на компьютере)
        ctx.setMode(mode.dataset.asMode).then(() => { dialogEl().querySelector('.bt-sheet__body')?.remove(); paint(); });
        return;
      }
      if (el.closest('[data-as-clear]')) {
        api('/assistant/clear', { method: 'POST' }).then(() => { st.messages = []; paint(); }).catch(() => null);
        return;
      }
      const say = el.closest('[data-as-say]');
      if (say) { send(say.dataset.asSay); return; }
      const go = el.closest('[data-as-go]');
      if (go) { dialogEl().close(); ctx.setTab(go.dataset.asGo); return; }
      if (el.closest('[data-as-photo-drop]')) { st.image = null; paint(); }
    }

    function onSubmit(event) {
      const form = event.target.closest('[data-as-form]');
      if (!form) return;
      event.preventDefault();
      send(form.elements.text.value.trim());
    }

    /** Скриншот или фото: уменьшаем до 1600 px, JPEG */
    async function onPhoto(event, { repaint = true } = {}) {
      const input = event.target.closest('[data-as-photo]');
      const file = input?.files?.[0];
      if (!file) return;
      input.value = '';
      try {
        const src = window.createImageBitmap ? await createImageBitmap(file) : null;
        if (!src) throw new Error('decode');
        const scale = Math.min(1, 1600 / Math.max(src.width, src.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(src.width * scale);
        canvas.height = Math.round(src.height * scale);
        const g = canvas.getContext('2d');
        g.fillStyle = '#fff';
        g.fillRect(0, 0, canvas.width, canvas.height);
        g.drawImage(src, 0, 0, canvas.width, canvas.height);
        st.image = { name: file.name, data: canvas.toDataURL('image/jpeg', 0.85) };
        st.msg = null;
      } catch {
        st.msg = { kind: 'error', text: t('bt.badPhoto') };
      }
      if (repaint) paint();
    }

    /** 🎙 Зажмите и говорите — распознавание речи браузера, текст в поле */
    function bindMic(dlg) {
      if (!Rec) return;
      let rec = null;
      let base = '';
      dlg.addEventListener('pointerdown', (event) => {
        const btn = event.target.closest('[data-as-mic]');
        if (!btn || rec) return;
        event.preventDefault();
        const ta = btn.closest('form').querySelector('.bt-bar__text');
        base = ta.value ? `${ta.value.trimEnd()} ` : '';
        rec = new Rec();
        rec.lang = ctx.speechLang();
        rec.interimResults = true;
        rec.continuous = true;
        rec.onresult = (e) => { let s = ''; for (const r of e.results) s += r[0].transcript; ta.value = base + s; grow(ta); ta.dispatchEvent(new Event('input', { bubbles: true })); };
        rec.onend = () => { rec = null; btn.classList.remove('is-on'); };
        try { rec.start(); btn.classList.add('is-on'); } catch { rec = null; }
      });
      const stop = () => { if (rec) { try { rec.stop(); } catch { /* уже остановлен */ } } };
      dlg.addEventListener('pointerup', stop);
      dlg.addEventListener('pointercancel', stop);
      dlg.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-as-mic]')) e.preventDefault(); });
    }

    return { renderButton, open };
  }

  window.STAFF_ASSISTANT = { create };
})();
