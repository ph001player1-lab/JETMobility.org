/*
 * «Помощник» — помощник сотрудников: кнопка на каждой вкладке и окно-чат.
 * Строка ввода — как у переписки с клиентом: ＋ вложение · текст · 🎙 (зажмите и
 * говорите) · ↑. Вложения — скриншоты, фото и PDF (до 4): кнопкой ＋, вставкой из буфера
 * (Ctrl+V) или перетаскиванием в окно; видны значками над строкой и в сообщении.
 * На телефоне окно на весь экран и строка ввода сверху (новые ответы сразу под ней),
 * на компьютере — снизу. Окно можно свернуть («—»): работаете в портале, а помощник
 * висит маленькой карточкой с последним ответом — нажали, и разговор снова открыт.
 * Отвечает по данным портала в рамках роли; ставит внутренние заявки, создаёт тикеты —
 * ссылки на них появляются под ответом.
 */
(function () {
  'use strict';

  const SUGGEST = ['as.s.tomorrow', 'as.s.free', 'as.s.mine', 'as.s.task', 'as.s.bug'];
  const MAX_FILES = 4;
  const MAX_PDF = 12 * 1024 * 1024;
  const IMG_SIDE = 2000;
  const MIN_KEY = 'as.min';

  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* хранилище недоступно */ } }
  };

  function create(ctx) {
    const { api, t, esc } = ctx;
    const st = { messages: null, ready: true, reason: null, busy: false, files: [], msg: null, loaded: false, min: store.get(MIN_KEY) === '1', unread: false,
      fixEdit: null, fixBusy: null, fixMsg: {} };
    const phone = () => window.matchMedia('(max-width: 720px)').matches;
    // 🎙 — общий микрофон портала (mic.js): нажали — слушаю, ещё раз — готово
    const Rec = () => Boolean(ctx.mic && ctx.mic.available());
    const fileUrl = (id) => `/api/staff/assistant/file?id=${encodeURIComponent(id)}`;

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
        // Первый вход после загрузки страницы — свёрнутый помощник остаётся свёрнутым; другой сотрудник — нет
        const first = !st.who;
        Object.assign(st, { who, messages: null, loaded: false, files: [], msg: null, busy: false, unread: false, min: first && who ? st.min : false });
        if (!first || !who) store.set(MIN_KEY, st.min ? '1' : null);
        document.getElementById('as-dialog')?.remove();
      }
      const barMode = ctx.signedIn() && ctx.mode() === 'bar';
      document.body.classList.toggle('as-barmode', barMode);
      renderBar(barMode);
      renderMini();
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

    const plusBtn = () => `<label class="bt-round bt-round--plus" title="${esc(t('as.attach'))}" aria-label="${esc(t('as.attach'))}">＋<input type="file" accept="image/*,application/pdf" multiple data-as-photo hidden></label>`;

    /** Строка помощника внизу экрана (вид «строка»): пишете или говорите — ответ откроется в окне помощника */
    function renderBar(show) {
      let el = document.getElementById('as-dockbar');
      if (!show) { el?.remove(); return; }
      if (el) return;
      el = document.createElement('div');
      el.id = 'as-dockbar';
      el.className = 'as-dockbar';
      el.innerHTML = `<form class="bt-bar as-dockbar__bar" data-as-dock autocomplete="off">
          ${plusBtn()}
          <textarea class="bt-bar__text" name="text" rows="1" placeholder="${esc(t('as.short'))}" aria-label="${esc(t('as.title'))}"></textarea>
          ${Rec() ? `<button type="button" class="bt-round bt-round--mic" data-as-mic aria-label="${esc(t('bt.mic'))}" title="${esc(t('bt.mic'))}">🎙</button>` : ''}
          <button type="submit" class="bt-round bt-round--send" aria-label="${esc(t('bt.send'))}" disabled>↑</button>
        </form>
        <div class="as-dockbar__chip" data-as-dockchip hidden></div>`;
      document.body.appendChild(el);
      const ta = el.querySelector('.bt-bar__text');
      const sendBtn = el.querySelector('[type=submit]');
      const sync = () => { grow(ta); sendBtn.disabled = !ta.value.trim() && !st.files.length; };
      el.addEventListener('input', sync);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !phone() && e.target === ta) { e.preventDefault(); el.querySelector('form').requestSubmit(); }
      });
      el.addEventListener('submit', (e) => {
        e.preventDefault();
        const text = ta.value.trim();
        if (!text && !st.files.length) return;
        ta.value = '';
        sync();
        // Вопрос — в окне помощника (там и ответ, и весь разговор)
        open().then(() => send(text)).finally(() => showChip());
      });
      el.addEventListener('change', async (e) => { await onPhoto(e); });
      el.addEventListener('paste', onPaste);
      el.addEventListener('click', (e) => {
        const drop = e.target.closest('[data-as-fdrop]');
        if (drop) { st.files.splice(Number(drop.dataset.asFdrop), 1); filesChanged(); }
      });
      el.syncSend = sync;
      bindMic(el);
    }

    /** Под строкой: прикреплённые вложения (или ошибка) */
    function showChip() {
      const bar = document.getElementById('as-dockbar');
      const chip = bar?.querySelector('[data-as-dockchip]');
      if (!chip) return;
      const html = st.files.length ? filesHtml() : st.msg ? `<span class="md-status is-${st.msg.kind}">${esc(st.msg.text)}</span>` : '';
      chip.innerHTML = html;
      chip.hidden = !html;
      bar.syncSend?.();
    }

    /* --------------------------------------------------- Вложения */

    /** Значки вложений над строкой ввода: картинка — миниатюрой, PDF — 📄 с именем; × — убрать */
    function filesHtml() {
      return `<div class="as-files">${st.files.map((f, i) => `
        <div class="as-file${f.pdf ? ' as-file--pdf' : ''}" title="${esc(f.name)}">
          ${f.pdf ? `<span class="as-file__pdf">📄</span><span class="as-file__name">${esc(f.name)}</span>` : `<img src="${f.data}" alt="${esc(f.name)}">`}
          <button type="button" class="as-file__x" data-as-fdrop="${i}" aria-label="${esc(t('bt.remove'))}" title="${esc(t('bt.remove'))}">×</button>
        </div>`).join('')}</div>`;
    }

    /** Вложения изменились: перерисовать строку в окне и под строкой внизу экрана */
    function filesChanged() {
      const dlg = document.getElementById('as-dialog');
      if (dlg?.open) paint({ keepBar: false });
      showChip();
    }

    const readAsDataUrl = (file) => new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(file);
    });

    /** Картинка — уменьшаем до 2000 px по длинной стороне, JPEG (мелкий текст скриншота читается) */
    async function imageData(file) {
      const src = window.createImageBitmap ? await createImageBitmap(file) : null;
      if (!src) throw new Error('decode');
      const scale = Math.min(1, IMG_SIDE / Math.max(src.width, src.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(src.width * scale));
      canvas.height = Math.max(1, Math.round(src.height * scale));
      const g = canvas.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(src, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.88);
    }

    /** Добавить файлы (кнопка ＋, вставка, перетаскивание): картинки и PDF, не больше 4 */
    async function addFiles(list) {
      st.msg = null;
      for (const file of list) {
        if (st.files.length >= MAX_FILES) { st.msg = { kind: 'error', text: t('as.fileMax') }; break; }
        const pdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
        const name = file.name && file.name !== 'image.png' ? file.name : pdf ? 'document.pdf' : `screenshot-${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}.jpg`;
        try {
          if (pdf) {
            if (file.size > MAX_PDF) { st.msg = { kind: 'error', text: t('as.fileBig') }; continue; }
            const data = (await readAsDataUrl(file)).replace(/^data:[^;,]*;/, 'data:application/pdf;');
            st.files.push({ name, pdf: true, data });
          } else if (/^image\//.test(file.type) || !file.type) {
            st.files.push({ name, pdf: false, data: await imageData(file) });
          } else {
            st.msg = { kind: 'error', text: t('as.fileType') };
          }
        } catch {
          st.msg = { kind: 'error', text: t(pdf ? 'as.fileType' : 'bt.badPhoto') };
        }
      }
      filesChanged();
    }

    async function onPhoto(event) {
      const input = event.target.closest('[data-as-photo]');
      const list = [...(input?.files || [])];
      if (!list.length) return;
      input.value = '';
      await addFiles(list);
    }

    /** Ctrl+V: скриншот из буфера — вложением; обычный текст (и таблица из Excel) — как текст */
    function onPaste(event) {
      const cd = event.clipboardData;
      if (!cd) return;
      const files = [...(cd.files || [])];
      if (!files.length) {
        for (const item of cd.items || []) if (item.kind === 'file') { const f = item.getAsFile(); if (f) files.push(f); }
      }
      if (!files.length || cd.getData('text/plain').trim()) return;
      event.preventDefault();
      addFiles(files);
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
        dlg.addEventListener('paste', onPaste);
        // Перетащили файл в окно — вложение
        dlg.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); dlg.classList.add('as-drop'); } });
        dlg.addEventListener('dragleave', (e) => { if (e.target === dlg) dlg.classList.remove('as-drop'); });
        dlg.addEventListener('drop', (e) => {
          dlg.classList.remove('as-drop');
          const files = [...(e.dataTransfer?.files || [])];
          if (!files.length) return;
          e.preventDefault();
          addFiles(files);
        });
        // Закрыли (×, Esc) — разговор остаётся (кнопка ✨ или строка внизу откроют его снова); свернули — карточка
        dlg.addEventListener('close', () => renderMini());
        bindMic(dlg);
      }
      return dlg;
    }

    const textHtml = (s) => esc(s).replace(/\n/g, '<br>');

    /* ---------------------------------- Правка «Парка» по предложению помощника */

    const dmy = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : iso || '');
    /** Значение поля карточки: статус — словом, даты — ДД.ММ.ГГГГ, бронь — «с – по» */
    function fixValue(field, v) {
      if (!v) return '—';
      if (field === 'status') return t(`status.${v}`);
      if (field === 'booking') { const [a, b] = v.split('|'); return `${dmy(a)} – ${dmy(b)}`; }
      if (['from', 'to', 'returned'].includes(field)) return dmy(v);
      return v;
    }
    const FIX_FIELDS = { fix_rent: ['from', 'to', 'clientName', 'clientPhone'], set_rent: ['from', 'to', 'clientName', 'clientPhone'],
      fix_booking: ['from', 'to', 'clientName', 'clientPhone'], new_booking: ['from', 'to', 'clientName', 'clientPhone'], set_free: ['returnDate'] };
    const FIX_LABEL = { from: 'fx.f.from', to: 'fx.f.to', clientName: 'fx.f.client', clientPhone: 'fx.f.phone', returnDate: 'fx.f.returned' };

    /**
     * Карточка «было → станет» под ответом помощника: ✓ Подтвердить · ✎ Поправить (даты, клиент) · Отмена.
     * Правку вносит только кнопка — тем же путём, что ручная правка в карточке техники.
     */
    function fixCard(f) {
      if (!f) return '';
      const pending = f.status === 'pending';
      const edit = pending && st.fixEdit === f.id;
      const busy = st.fixBusy === f.id;
      const err = st.fixMsg[f.id];
      const head = `<div class="as-fix__head">🛠 <b>${esc(t('fx.title'))}</b> · ${esc(f.name)} · <span class="plate">${esc(f.plate)}</span></div>
        <div class="as-fix__what">${esc(t(`fx.change.${f.change}`))}${f.note ? ` <span class="muted">· ${esc(f.note)}</span>` : ''}</div>`;
      const body = edit
        ? `<div class="as-fix__form">${FIX_FIELDS[f.change].map((k) => `<label class="as-fix__field"><span>${esc(t(FIX_LABEL[k]))}</span>
            <input name="${k}" ${['from', 'to', 'returnDate'].includes(k) ? 'type="date"' : k === 'clientPhone' ? 'type="tel" inputmode="tel"' : 'type="text"'} value="${esc(f.values?.[k] || '')}"></label>`).join('')}</div>`
        : `<table class="as-fix__rows"><tbody>${f.rows.map((r) => `<tr><th>${esc(t(`fx.f.${r.field}`))}</th>
            <td class="as-fix__was">${esc(fixValue(r.field, r.before))}</td><td class="as-fix__arrow">→</td><td class="as-fix__new">${esc(fixValue(r.field, r.after))}</td></tr>`).join('')}</tbody></table>`;
      const foot = pending
        ? `<div class="as-fix__btns">
            <button type="button" class="btn btn--primary btn--small" data-as-fix-ok="${f.id}"${busy ? ' disabled' : ''}>${esc(t('fx.ok'))}</button>
            ${edit ? `<button type="button" class="btn btn--small" data-as-fix-back="${f.id}"${busy ? ' disabled' : ''}>${esc(t('fx.back'))}</button>`
              : `<button type="button" class="btn btn--small" data-as-fix-edit="${f.id}"${busy ? ' disabled' : ''}>${esc(t('fx.edit'))}</button>`}
            <button type="button" class="btn btn--small as-fix__cancel" data-as-fix-cancel="${f.id}"${busy ? ' disabled' : ''}>${esc(t('fx.cancel'))}</button></div>`
        : `<div class="as-fix__state as-fix__state--${f.status}">${esc(f.status === 'done' ? t('fx.done', { who: f.doneBy || '', at: f.doneAt ? new Date(f.doneAt).toLocaleString(undefined, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '' })
          : f.status === 'cancelled' ? t('fx.cancelled') : t('fx.expired'))}</div>`;
      return `<div class="as-fix as-fix--${f.status}" data-as-fix="${f.id}">${head}${body}${err ? `<p class="md-status is-error">${esc(err)}</p>` : ''}${foot}</div>`;
    }

    /** Подтвердить (с правками из «✎ Поправить») или отменить — карточка обновляется в разговоре */
    async function fixAction(id, action) {
      const card = document.querySelector(`#as-dialog [data-as-fix="${id}"]`);
      const edits = {};
      if (action === 'confirm' && st.fixEdit === id && card) for (const el of card.querySelectorAll('.as-fix__form input')) edits[el.name] = el.value.trim();
      st.fixBusy = id;
      delete st.fixMsg[id];
      paint({ keepBar: true, keepScroll: true });
      try {
        const r = await api('/assistant/fix', { body: { id, action, edits } });
        for (const m of st.messages || []) for (const d of m.done || []) if (d.type === 'fix' && d.id === id) d.fix = r.proposal;
        st.fixEdit = null;
        if (action === 'confirm') ctx.reload();
      } catch (err) {
        const key = `fx.err.${err.code}`;
        const text = t(key);
        st.fixMsg[id] = text && text !== key ? text : t('fx.err.failed');
      }
      st.fixBusy = null;
      paint({ keepBar: true, keepScroll: true });
    }

    function doneLinks(done) {
      if (!done?.length) return '';
      const cards = done.filter((d) => d.type === 'fix').map((d) => fixCard(d.fix)).join('');
      return `${cards}<div class="as-done">${done.map((d) => (d.type === 'task' ? `<button type="button" class="chip" data-as-go="requests">🗂 ${esc(t('as.task', { id: d.id }))}</button>`
        : d.type === 'ticket' ? `<button type="button" class="chip" data-as-go="tickets">🐞 ${esc(t('as.ticket', { id: d.id }))}</button>`
          : d.type === 'request_comment' ? `<button type="button" class="chip" data-as-go="requests">💬 ${esc(t('as.comment', { id: d.id }))}</button>` : '')).join('')}</div>`;
    }

    /** Вложения в сообщении: с сервера — ссылкой (откроется в новой вкладке), только что отправленные — превью */
    function msgFiles(m) {
      const list = m.files?.length ? m.files.map((f) => ({ ...f, url: fileUrl(f.id), pdf: f.mime === 'application/pdf' }))
        : (m.local || []).map((f) => ({ ...f, url: null }));
      if (!list.length) return '';
      return `<div class="as-msg__files">${list.map((f) => {
        const inner = f.pdf ? `<span class="as-file__pdf">📄</span><span class="as-file__name">${esc(f.name)}</span>` : `<img src="${f.url || f.data}" alt="${esc(f.name)}" loading="lazy">`;
        return f.url ? `<a class="as-file${f.pdf ? ' as-file--pdf' : ''}" href="${f.url}" target="_blank" rel="noopener" title="${esc(t('as.fileOpen'))}: ${esc(f.name)}">${inner}</a>`
          : `<span class="as-file${f.pdf ? ' as-file--pdf' : ''}">${inner}</span>`;
      }).join('')}</div>`;
    }

    function bubbles() {
      const list = st.messages || [];
      const items = list.map((m) => {
        const attached = m.files?.length || m.local?.length;
        // Вопрос только с вложением — без значка-заглушки вместо текста
        const text = attached && /^(📎|📷)$/u.test(m.text) ? '' : `${m.image && !attached ? '📷 ' : ''}${textHtml(m.text)}`;
        return `<div class="bt-msg as-msg as-msg--${m.role}">${msgFiles(m)}
          ${text ? `<div class="bt-msg__text">${text}</div>` : ''}${m.role === 'assistant' ? doneLinks(m.done) : ''}</div>`;
      });
      if (st.busy) items.push(`<div class="bt-msg as-msg as-msg--assistant as-msg--busy"><div class="bt-msg__text">${esc(t('as.thinking'))}<span class="as-dots"><i></i><i></i><i></i></span></div></div>`);
      if (!list.length && !st.busy) {
        return `<div class="as-hello"><p><b>✨ ${esc(t('as.hello'))}</b></p><p class="muted">${esc(t('as.helloTip'))}</p>
          <div class="as-suggest">${SUGGEST.map((k) => `<button type="button" class="chip" data-as-say="${esc(t(k))}">${esc(t(k))}</button>`).join('')}</div></div>`;
      }
      return (phone() ? items.reverse() : items).join('');
    }

    // Почему Помощник не отвечает: общий лимит, нет ключа, бот ③ выключен или его бюджет исчерпан
    const AI_BLOCK = { ai_limit: 'as.limit', ai_no_key: 'as.noKey', ai_bot_off: 'as.off', ai_bot_budget: 'as.budget' };

    function bar() {
      if (!st.ready) return `<p class="md-status is-error bt-nowrite">${esc(t(AI_BLOCK[st.reason] || 'as.noKey'))}</p>`;
      return `${st.files.length ? filesHtml() : ''}<form class="bt-bar" data-as-form autocomplete="off">
          ${plusBtn()}
          <textarea class="bt-bar__text" name="text" rows="1" placeholder="${esc(t(Rec() ? 'as.placeholderMic' : 'as.placeholder'))}"></textarea>
          ${Rec() ? `<button type="button" class="bt-round bt-round--mic" data-as-mic aria-label="${esc(t('bt.mic'))}" title="${esc(t('bt.mic'))}">🎙</button>` : ''}
          <button type="submit" class="bt-round bt-round--send" aria-label="${esc(t('bt.send'))}"${st.busy ? ' disabled' : ''}>↑</button>
        </form>
        <div class="bt-bar__note"><span class="muted jr-small">${esc(t('as.note'))}</span>
          ${st.msg ? `<span class="md-status is-${st.msg.kind}">${esc(st.msg.text)}</span>` : ''}</div>`;
    }

    function paint({ keepBar = false, keepScroll = false } = {}) {
      const dlg = dialogEl();
      if (!dlg.querySelector('.bt-sheet__body')) {
        dlg.innerHTML = `<div class="sheet__body bt-sheet__body">
          <div class="sheet__head as-head"><div><h2>✨ ${esc(t('as.title'))}</h2><div class="muted jr-small">${esc(t('as.sub'))}</div>
              <div class="as-mode">${esc(t('as.modeLabel'))} <button type="button" class="link" data-as-mode="${ctx.mode() === 'bar' ? 'button' : 'bar'}">${esc(t(ctx.mode() === 'bar' ? 'as.modeToButton' : 'as.modeToBar'))}</button></div></div>
            <div class="bt-head__btns"><button type="button" class="btn btn--small" data-as-clear>${esc(t('as.new'))}</button>
            <button type="button" class="icon-btn icon-btn--plain as-minbtn" data-as-min aria-label="${esc(t('as.min'))}" title="${esc(t('as.min'))}">—</button>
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
      const prev = box.scrollTop;
      box.innerHTML = st.messages === null ? `<p class="muted bt-empty">${esc(t('app.loading'))}</p>` : bubbles();
      // Карточка правки — прокрутка остаётся на месте; новые сообщения — к последнему
      box.scrollTop = keepScroll ? prev : phone() ? 0 : box.scrollHeight;
    }

    function grow(ta) {
      ta.style.height = 'auto';
      if (ta.value) ta.style.height = `${Math.min(160, ta.scrollHeight)}px`;
    }

    async function load() {
      if (st.loaded) return;
      try {
        const r = await api('/assistant');
        Object.assign(st, { messages: r.messages, ready: r.ready, reason: r.reason, loaded: true });
      } catch { st.messages = st.messages || []; }
    }

    async function open() {
      const dlg = dialogEl();
      setMin(false);
      paint();
      if (!dlg.open) dlg.showModal();
      if (!phone()) dlg.querySelector('.bt-bar__text')?.focus();
      if (!st.loaded) { await load(); paint(); }
    }

    async function send(text) {
      if (st.busy || (!text && !st.files.length)) return;
      const files = st.files;
      st.messages = [...(st.messages || []), { role: 'user', text: text || '📎', image: files.length > 0, local: files, at: new Date().toISOString() }];
      st.busy = true;
      st.files = [];
      st.msg = null;
      const dlg = dialogEl();
      const ta = dlg.querySelector('.bt-bar__text');
      if (ta) { ta.value = ''; grow(ta); }
      paint();
      renderMini();
      try {
        const r = await api('/assistant/ask', { body: { text, files: files.map((f) => ({ name: f.name, data: f.data })), tab: ctx.tab() } });
        st.messages = r.messages;
        // Ответ пришёл, пока окно свёрнуто, — отметить на карточке
        if (st.min) st.unread = true;
        // Поставил заявку или комментарий — обновить вкладку «Заявки»
        if (r.done?.length) ctx.reload();
      } catch (err) {
        st.messages = st.messages.slice(0, -1);
        const box = dialogEl().querySelector('.bt-bar__text');
        if (box && !box.value) box.value = text;
        if (files.length) st.files = files;
        st.msg = { kind: 'error', text: t(err.code === 'too_many_requests' ? 'as.tooMany' : AI_BLOCK[err.code] ? AI_BLOCK[err.code]
          : err.code === 'file_type' ? 'as.fileType' : err.code === 'file_too_big' ? 'as.fileBig' : err.code === 'too_many_files' ? 'as.fileMax' : 'as.failed') };
      }
      st.busy = false;
      paint();
      renderMini();
      showChip();
    }

    /* ------------------------------------------- Свёрнутый помощник */

    function setMin(on) {
      st.min = on;
      if (!on) st.unread = false;
      store.set(MIN_KEY, on ? '1' : null);
      renderMini();
    }

    /** Свернуть: окно закрыто, разговор (и набранный текст, вложения) остаётся; карточка — вернуться */
    function minimize() {
      setMin(true);
      const dlg = document.getElementById('as-dialog');
      if (dlg?.open) dlg.close();
    }

    /**
     * Карточка свёрнутого помощника: слева внизу (на телефоне — строкой над меню), с последним ответом.
     * Пока помощник думает — «Думаю…»; пришёл ответ — «новый ответ» и подсветка.
     */
    function renderMini() {
      let el = document.getElementById('as-mini');
      const show = st.min && ctx.signedIn() && !document.getElementById('as-dialog')?.open;
      if (!show) { el?.remove(); return; }
      if (!st.loaded && !st.loading) {
        st.loading = true;
        load().finally(() => { st.loading = false; renderMini(); });
      }
      if (!el) {
        el = document.createElement('div');
        el.id = 'as-mini';
        el.className = 'as-mini';
        el.setAttribute('role', 'region');
        el.addEventListener('click', (e) => {
          if (e.target.closest('[data-as-mini-x]')) { setMin(false); return; }
          if (e.target.closest('[data-as-mini-open]')) open();
        });
        document.body.appendChild(el);
      }
      const last = [...(st.messages || [])].reverse().find((m) => m.role === 'assistant');
      const state = st.busy ? `${esc(t('as.thinking'))}<span class="as-dots"><i></i><i></i><i></i></span>`
        : st.unread ? `<b class="as-mini__new">● ${esc(t('as.newReply'))}</b>` : esc(t('as.minNote'));
      el.classList.toggle('as-mini--new', st.unread);
      el.setAttribute('aria-label', t('as.minTitle'));
      el.innerHTML = `<div class="as-mini__head">
          <button type="button" class="as-mini__title" data-as-mini-open title="${esc(t('as.expand'))}">✨ <b>${esc(t('as.minTitle'))}</b> <span class="as-mini__state">${state}</span></button>
          <button type="button" class="icon-btn icon-btn--plain as-mini__btn" data-as-mini-open aria-label="${esc(t('as.expand'))}" title="${esc(t('as.expand'))}">⤢</button>
          <button type="button" class="icon-btn icon-btn--plain as-mini__btn" data-as-mini-x aria-label="${esc(t('bt.close'))}" title="${esc(t('bt.close'))}">×</button>
        </div>
        ${last ? `<div class="as-mini__text"${phone() ? ' data-as-mini-open' : ''}>${textHtml(last.text)}</div>` : ''}`;
    }

    /* ------------------------------------------------------- События */

    function onClick(event) {
      const el = event.target;
      if (el.closest('[data-as-close]')) { setMin(false); dialogEl().close(); return; }
      if (el.closest('[data-as-min]')) { minimize(); return; }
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
      // Ссылка на заявку или тикет — помощник сворачивается, к разговору можно вернуться
      if (go) { minimize(); ctx.setTab(go.dataset.asGo); return; }
      const drop = el.closest('[data-as-fdrop]');
      if (drop) { st.files.splice(Number(drop.dataset.asFdrop), 1); filesChanged(); return; }
      const fx = el.closest('[data-as-fix-ok], [data-as-fix-edit], [data-as-fix-back], [data-as-fix-cancel]');
      if (fx) {
        const d = fx.dataset;
        if (d.asFixEdit) { st.fixEdit = Number(d.asFixEdit); paint({ keepBar: true, keepScroll: true }); }
        else if (d.asFixBack) { st.fixEdit = null; paint({ keepBar: true, keepScroll: true }); }
        else if (d.asFixOk) fixAction(Number(d.asFixOk), 'confirm');
        else if (d.asFixCancel) fixAction(Number(d.asFixCancel), 'cancel');
      }
    }

    function onSubmit(event) {
      const form = event.target.closest('[data-as-form]');
      if (!form) return;
      event.preventDefault();
      send(form.elements.text.value.trim());
    }

    /** 🎙 — нажмите и говорите (mic.js), текст — в поле */
    function bindMic(el) {
      if (ctx.mic) ctx.mic.bind(el, '[data-as-mic]');
    }

    return { renderButton, open };
  }

  window.STAFF_ASSISTANT = { create };
})();
