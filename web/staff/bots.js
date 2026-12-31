/*
 * Вкладка «💬 Переписки» (раньше «Боты»; владелец и админ) и окно переписки с клиентом (из вкладки и из заявки).
 *   Все переписки — 🛡 кого остановил охранник, «Внимание» (заявки без ответа, клиенты ждут),
 *     все переписки клиентов: что писал клиент, что ответил бот и менеджер
 *   Без заявки — разговоры, которые не дошли до заявки, и почему (модуль dialogs.js, раздел «Диалоги»)
 * Настройки ботов (каналы, стиль, напоминания, пороги охранника) — в их карточках во вкладке
 * «🪪 Персонал» (botpanels.js). Журнал разговоров сотрудников с Помощником — в карточке Наставника ③.
 * Окно переписки: менеджер пишет клиенту прямо из портала — с номера компании, с подписью
 * «👤 Антон, менеджер JET Mobility». «Взять разговор» — бот в этом чате молчит,
 * «Вернуть боту» — бот снова отвечает. Строка ввода: ＋ фото · текст · 🎤 (зажмите и говорите) · ➤.
 * На телефоне строка ввода сверху, на компьютере — снизу.
 */
(function () {
  'use strict';

  const POLL_TAB_MS = 30000;
  const POLL_CHAT_MS = 5000;

  function create(ctx) {
    const { api, t, esc } = ctx;
    const st = {
      view: 'chats', data: null, chats: null, filter: 'all', q: '', failed: false,
      chat: null, chatOpen: null, chatMsg: null, sending: false, timer: null,
      // 📎 attach — что уйдёт клиенту (фото, файлы, договоры), attMenu — меню открыто, cat — каталог
      attach: [], attMenu: false, cat: null, chatTimer: null,
      // Перевод переписки на язык портала (вкл. по умолчанию); ответ менеджера — на язык клиента при отправке.
      // pending — сообщение отправляется (переводится): видно внизу переписки, пока не ушло
      trOn: readTr(), pending: null
    };
    const when = (iso) => (iso ? ctx.dateTime(iso) : '—');
    const ago = (min) => (min >= 60 ? t('bt.hours', { n: Math.floor(min / 60), m: min % 60 }) : t('bt.minutes', { n: min }));
    const chIcon = (ch) => (ch === 'telegram' ? window.ChLogo.tg(15) : window.ChLogo.wa(15));
    const phone = () => window.matchMedia('(max-width: 720px)').matches;
    const uiLang = () => (['ru', 'en', 'th'].includes(window.STAFF_LANG) ? window.STAFF_LANG : 'ru');
    function readTr() {
      try { return localStorage.getItem('bt.translate') !== '0'; } catch { return true; }
    }
    function saveTr(on) {
      try { localStorage.setItem('bt.translate', on ? '1' : '0'); } catch { /* без памяти — только на этот раз */ }
    }

    /* ---------------------------------------------------------- Загрузка */

    // «Без заявки» — у кого открыт раздел «Диалоги»; переписки — у кого «Боты» (владелец и админ)
    const view = () => (!ctx.canChats() ? 'dialogs' : st.view === 'dialogs' && ctx.canDialogs() ? 'dialogs' : 'chats');

    // first — открыли вкладку (тогда и «Без заявки» грузим заново); фоновый опрос — только переписки
    async function load(first = true) {
      if (first && view() === 'dialogs') ctx.dialogs().load();
      if (!ctx.canChats()) return;
      try {
        const [data, chats] = await Promise.all([api('/bots'), api(`/bots/chats?filter=${st.filter}&q=${encodeURIComponent(st.q)}`)]);
        st.data = data;
        st.chats = chats.chats || [];
        st.failed = false;
      } catch {
        st.failed = true;
      }
      ctx.rerender();
      clearTimeout(st.timer);
      st.timer = setTimeout(() => { if (ctx.active()) load(false); }, POLL_TAB_MS);
    }

    /* --------------------------------------------------------- Вкладка */

    function attention(list) {
      if (!list?.length) return `<p class="muted">✅ ${esc(t('bt.allGood'))}</p>`;
      return `<ul class="bt-att">${list.map((a) => `<li class="bt-att__i bt-att__i--${a.level}">
        ${a.kind === 'not_taken'
          ? `⏰ ${esc(t('bt.notTaken', { id: a.requestId, time: ago(a.minutes) }))}${a.client ? ` · ${esc(a.client)}` : ''}
             <button type="button" class="btn btn--small" data-bt-request="${a.requestId}">${esc(t('bt.openRequest'))}</button>`
          : `💬 ${esc(t('bt.waiting', { name: a.client || '—', time: ago(a.minutes) }))}${a.heldBy ? ` · ${esc(t('bt.handles', { name: a.heldBy }))}` : ''}${a.requestId ? ` · #${a.requestId}` : ''}
             <button type="button" class="btn btn--small btn--primary" data-bt-chat="${esc(a.chatKey)}">${esc(t('bt.answer'))}</button>`}
      </li>`).join('')}</ul>`;
    }

    /* --------------------------------------------------------- 🛡 Охранник */

    const msgLine = (m) => (m ? `<p class="md-status is-${m.kind}" role="status">${esc(m.text)}</p>` : '');
    /** Почему охранник остановил бота — понятной строкой */
    const guardReason = (g) => t(`bt.g.r.${g.reason}`, { d: g.detail || '' });
    // Сроки блока: день, неделя, месяц и «без срока» (до «Разблокировать»)
    const BLOCKS = ['day', 'week', 'month', 'forever'];
    const guardButtons = (key, blocked = false) => `<div class="dc-actions bt-guard__btns">
        <button type="button" class="btn btn--small btn--primary" data-bt-guard="release" data-key="${esc(key)}"${st.guardBusy ? ' disabled' : ''}>✅ ${esc(t(blocked ? 'bt.g.unblock' : 'bt.g.release'))}</button>
        ${BLOCKS.map((a) => `<button type="button" class="btn btn--small btn--danger" data-bt-guard="${a}" data-key="${esc(key)}"${st.guardBusy ? ' disabled' : ''}>⛔ ${esc(t(`bt.g.${a}`))}</button>`).join('')}
      </div>`;
    /** Бот заблокирован: до даты или без срока (до «Разблокировать») */
    const blockedText = (g, here = false) => (g.forever
      ? t(here ? 'bt.g.blockedHereForever' : 'bt.g.blockedForever', { name: g.decidedBy || '—' })
      : t(here ? 'bt.g.blockedHere' : 'bt.g.blockedUntil', { date: when(g.until), name: g.decidedBy || '—' }));

    /** Сводка: «🛡 Охранник» — кого остановил (решите) и кого заблокировали */
    function guardCard(g) {
      if (!g || (!g.held?.length && !g.blocked?.length)) return '';
      const row = (x, blocked) => `<li class="bt-guard__i${blocked ? ' is-blocked' : ''}">
          <div>${chIcon(x.channel)} <b>${esc(x.name || x.key)}</b> <span class="muted jr-small">${esc(when(x.at))}</span></div>
          <div>${blocked ? `⛔ ${esc(blockedText(x))}` : `🛡 ${esc(guardReason(x))}`}</div>
          ${x.sample && !blocked ? `<div class="bt-guard__text">«${esc(x.sample)}»</div>` : ''}
          <div class="dc-actions"><button type="button" class="btn btn--small" data-bt-chat="${esc(x.key)}">🗨 ${esc(t('bt.g.open'))}</button></div>
          ${blocked ? `<div class="dc-actions"><button type="button" class="btn btn--small" data-bt-guard="release" data-key="${esc(x.key)}"${st.guardBusy ? ' disabled' : ''}>✅ ${esc(t('bt.g.unblock'))}</button></div>` : guardButtons(x.key)}
        </li>`;
      return `<section class="card bt-card bt-card--guard"><h3>🛡 ${esc(t('bt.g.title'))}</h3>
        ${g.held.length ? `<p class="jr-small">${esc(t('bt.g.heldLead'))}</p><ul class="bt-guard">${g.held.map((x) => row(x, false)).join('')}</ul>` : ''}
        ${g.blocked.length ? `<div class="mk-label">⛔ ${esc(t('bt.g.blockedTitle'))}</div><ul class="bt-guard">${g.blocked.map((x) => row(x, true)).join('')}</ul>` : ''}
        ${msgLine(st.guardMsg)}
        <p class="muted jr-small">${esc(t('bt.g.tip'))}</p></section>`;
    }

    /** В шапке переписки: охранник остановил бота / бот заблокирован / пропустили */
    function guardLine(d) {
      const g = d?.guard;
      // Охранник диалог не трогал (или пропустил): владелец и админ могут сами заблокировать бота без срока
      const manual = d?.guardDecide && d.chat?.key
        ? `<div class="dc-actions"><button type="button" class="btn btn--small" data-bt-guard="forever" data-key="${esc(d.chat.key)}"${st.guardBusy ? ' disabled' : ''}>⛔ ${esc(t('bt.g.blockManual'))}</button></div>` : '';
      if (!g) return manual ? `<div class="bt-guard-line bt-guard-line--none">${manual}${msgLine(st.chatGuardMsg)}</div>` : '';
      const text = g.state === 'held' ? `🛡 ${t('bt.g.heldHere', { reason: guardReason(g) })}`
        : g.state === 'blocked' ? `⛔ ${blockedText(g, true)}`
          : `✅ ${t('bt.g.trustedHere', { date: when(g.until), name: g.decidedBy || '—' })}`;
      const btns = !d.guardDecide ? '' : g.state === 'held' ? guardButtons(g.key)
        : g.state === 'blocked' ? `<div class="dc-actions"><button type="button" class="btn btn--small" data-bt-guard="release" data-key="${esc(g.key)}"${st.guardBusy ? ' disabled' : ''}>✅ ${esc(t('bt.g.unblock'))}</button></div>` : manual;
      return `<div class="bt-guard-line bt-guard-line--${esc(g.state)}"><div>${esc(text)}</div>${btns}${msgLine(st.chatGuardMsg)}</div>`;
    }

    /** «Пропустить» / «Заблокировать» на день, неделю, месяц или без срока (владелец и админ) */
    async function decideGuard(key, action, inChat = false) {
      if (st.guardBusy) return;
      const ask = action === 'forever' ? t('bt.g.blockAskForever') : t('bt.g.blockAsk', { period: t(`bt.g.${action}`) });
      if (action !== 'release' && !window.confirm(ask)) return;
      st.guardBusy = true;
      if (inChat) paintChat(); else ctx.rerender();
      try {
        const r = await api('/bots/guard/decide', { body: { key, action } });
        if (st.data) st.data.guard = { held: r.held, blocked: r.blocked, trusted: r.trusted };
        if (st.chat?.chat?.key === key) st.chat = { ...st.chat, guard: r.guard };
        const msg = { kind: 'ok', text: t(action === 'release' ? `bt.g.released.${r.after || 'none'}` : 'bt.g.blockedOk') };
        if (inChat) st.chatGuardMsg = msg; else st.guardMsg = msg;
        // 🔔 и число на вкладке браузера — сразу
        if (ctx.attentionChanged) ctx.attentionChanged();
      } catch {
        const msg = { kind: 'error', text: t('bt.failed') };
        if (inChat) st.chatGuardMsg = msg; else st.guardMsg = msg;
      }
      st.guardBusy = false;
      if (inChat) { paintChat(); fetchChat(); } else ctx.rerender();
    }

    // Журнал разговора с Помощником: перевод на язык портала (как в переписке с клиентами)
    const staffLog = { email: null, timer: null, tries: 0 };
    async function openStaffLog(email, again = false) {
      let dlg = document.getElementById('bt-staff-dialog');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'bt-staff-dialog';
        dlg.className = 'sheet bt-sheet';
        document.body.append(dlg);
        dlg.addEventListener('click', (e) => {
          if (e.target.closest('[data-bt-staff-close]')) dlg.close();
          if (e.target.closest('[data-bt-staff-tr]')) { st.trOn = !st.trOn; saveTr(st.trOn); openStaffLog(staffLog.email, true); }
        });
        dlg.addEventListener('close', () => { clearTimeout(staffLog.timer); staffLog.email = null; });
      }
      clearTimeout(staffLog.timer);
      if (!again) staffLog.tries = 0;
      staffLog.email = email;
      const trBtn = (tr) => {
        const status = !st.trOn || !tr ? ''
          : tr.error ? ` · <span class="muted">${esc(t(['ai_no_key', 'ai_limit', 'ai_no_credit', 'ai_bot_off', 'ai_bot_budget', 'ai_task_off'].includes(tr.error) ? 'bt.tr.noAi' : 'bt.tr.error'))}</span>`
            : tr.pending ? ` · <span class="muted">${esc(t('bt.tr.pending'))}</span>` : '';
        return `<div class="bt-head__state"><button type="button" class="link bt-tr-toggle" data-bt-staff-tr aria-pressed="${st.trOn}">🌐 ${esc(t(st.trOn ? 'bt.tr.on' : 'bt.tr.off'))}</button>${status}</div>`;
      };
      const head = (name, tr) => `<div class="sheet__head bt-head"><div><div class="muted">✨ ${esc(t('bt.asLog'))}</div><h2>${esc(name)}</h2>${trBtn(tr)}</div>
        <div class="bt-head__btns"><button type="button" class="icon-btn icon-btn--plain" data-bt-staff-close aria-label="${esc(t('bt.close'))}">×</button></div></div>`;
      if (!again) dlg.innerHTML = `<div class="sheet__body bt-sheet__body">${head(email, null)}<div class="bt-msgs"><p class="muted bt-empty">${esc(t('app.loading'))}</p></div></div>`;
      if (!dlg.open) dlg.showModal();
      try {
        const r = await api(`/bots/assistant?staff=${encodeURIComponent(email)}${st.trOn ? `&tl=${uiLang()}` : ''}`);
        if (staffLog.email !== email || !dlg.open) return;
        const tr = st.trOn ? r.tr : null;
        const done = (d) => (d.type === 'task' ? t('as.task', { id: d.id }) : d.type === 'ticket' ? t('as.ticket', { id: d.id }) : t('as.comment', { id: d.id }));
        const trOf = (m) => {
          const v = tr?.translations?.[m.id];
          return v ? `<div class="bt-msg__tr" lang="${esc(tr.lang)}">🌐 ${esc(v).replace(/\n/g, '<br>')}</div>` : '';
        };
        const bubbles = r.messages.map((m) => `<div class="bt-msg ${m.role === 'user' ? 'bt-msg--client' : 'bt-msg--bot'}">
            <div class="bt-msg__meta">${esc(m.role === 'user' ? `🧑‍💼 ${r.name}` : `✨ ${t('as.title')}`)} · ${esc(when(m.at))}</div>
            <div class="bt-msg__text">${m.image ? '📷 ' : ''}${esc(m.text).replace(/\n/g, '<br>')}${m.done?.length ? `<br><span class="muted">→ ${esc(m.done.map(done).join(', '))}</span>` : ''}</div>
            ${trOf(m)}</div>`).join('');
        const old = dlg.querySelector('.bt-msgs');
        const atEnd = !again || !old || old.scrollHeight - old.scrollTop - old.clientHeight < 60;
        const keep = old ? old.scrollTop : 0;
        dlg.innerHTML = `<div class="sheet__body bt-sheet__body">${head(r.name, tr)}<div class="bt-msgs">${bubbles || `<p class="muted bt-empty">${esc(t('bt.noMessages'))}</p>`}</div></div>`;
        const box = dlg.querySelector('.bt-msgs');
        box.scrollTop = atEnd ? box.scrollHeight : keep;
        // Перевод идёт в фоне — заберём его через несколько секунд (не дольше минуты)
        if (tr?.pending && !tr.error && staffLog.tries < 12) {
          staffLog.tries += 1;
          staffLog.timer = setTimeout(() => { if (dlg.open && staffLog.email === email) openStaffLog(email, true); }, 5000);
        }
      } catch {
        const box = dlg.querySelector('.bt-msgs');
        if (box && !again) box.innerHTML = `<p class="md-status is-error">${esc(t('bt.failed'))}</p>`;
      }
    }

    function chatsView() {
      const d = st.data;
      const filters = ['all', 'waiting', 'held', 'guard', 'unknown', 'wa', 'tg'].map((f) => `<button type="button" class="chip" data-bt-filter="${f}" aria-pressed="${st.filter === f}">${esc(t(`bt.f.${f}`))}</button>`).join('');
      const list = st.chats;
      const rows = !list ? `<div class="empty">${esc(t(st.failed ? 'app.loadFailed' : 'app.loading'))}</div>` : !list.length ? `<div class="empty">${esc(t('bt.noChats'))}</div>`
        : `<ul class="bt-chats">${list.map((c) => `<li><button type="button" class="bt-chat-row${c.waiting ? ' bt-chat-row--wait' : ''}" data-bt-chat="${esc(c.key)}">
            <span class="bt-chat-row__top"><b>${chIcon(c.channel)} ${esc(c.name || c.phone || c.key)}</b>${c.line === 'work' ? ` <span class="muted">${esc(window.trRu('рабочий телефон'))}</span>` : ''}${c.phone && c.name ? ` <span class="muted">${esc(c.phone)}</span>` : ''}
              <span class="bt-chat-row__time muted">${esc(when(c.lastAt))}</span></span>
            <span class="bt-chat-row__text muted">${esc({ client: '👤', bot: '🤖', manager: '🧑‍💼' }[c.lastWho] || '')} ${esc(c.lastText)}</span>
            <span class="bt-chat-row__tags">${c.waiting ? `<span class="pill pill--rent">${esc(t('bt.waitsReply'))}</span>` : ''}${c.heldBy ? `<span class="pill">${esc(t('bt.handles', { name: c.heldBy.name }))}</span>` : ''}${c.request ? `<span class="pill">#${c.request}</span>` : ''}${c.ad ? `<span class="pill" title="${esc(t('rq.ad'))}">📣</span>` : ''}</span>
          </button></li>`).join('')}</ul>`;
      // Сверху — что требует решения: охранник остановил бота, заявки без ответа, клиенты ждут
      const att = d ? `<section class="card bt-card bt-card--att"><h3>⚠️ ${esc(t('bt.attention'))}</h3>${attention(d.attention)}
          <p class="muted jr-small">${esc(t('bt.attentionTip'))}</p></section>` : '';
      return `${d ? guardCard(d.guard) : ''}${att}
        <div class="toolbar bt-toolbar"><input class="search" type="search" placeholder="${esc(t('bt.search'))}" value="${esc(st.q)}" data-bt-search autocomplete="off"><div class="chips">${filters}</div></div>${rows}
        <p class="muted jr-small bt-where">⚙ ${esc(t('bt.settingsMoved'))} <button type="button" class="link" data-goto="team">${esc(t('bt.toTeam'))} →</button></p>`;
    }

    function render() {
      const v = view();
      if (v === 'dialogs' && !ctx.canChats()) return `<div class="bt">${ctx.dialogs().render()}</div>`;
      const att = (st.data?.attention?.length || 0);
      const held = (st.data?.guard?.held?.length || 0);
      const views = [`<button type="button" class="chip" data-bt-view="chats" aria-pressed="${v === 'chats'}">${esc(t('bt.v.chats'))}${att ? ` · ⚠️ ${att}` : ''}${held ? ` · 🛡 ${held}` : ''}</button>`,
        ctx.canDialogs() ? `<button type="button" class="chip" data-bt-view="dialogs" aria-pressed="${v === 'dialogs'}">${esc(t('bt.v.dialogs'))}</button>` : ''].join('');
      return `<div class="bt"><h2 class="bt-title">💬 ${esc(t('tab.bots'))}</h2><div class="chips bt-views">${views}</div>${v === 'dialogs' ? ctx.dialogs().render() : chatsView()}</div>`;
    }

    /** Фоновое обновление: в «Без заявки» — пока не раскрыт разговор и не идёт разбор */
    const canRefresh = () => (view() === 'dialogs' ? ctx.dialogs().canRefresh() : true);

    /* -------------------------------------------------- Окно переписки */

    /** Закрыть окно переписки (переходим в «Заявки») */
    const closeChat = () => { const d = document.getElementById('bt-dialog'); if (d?.open) d.close(); };

    function dialogEl() {
      let dlg = document.getElementById('bt-dialog');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'bt-dialog';
        dlg.className = 'sheet bt-sheet';
        document.body.append(dlg);
        dlg.addEventListener('close', () => { st.chatOpen = null; st.chat = null; resetAttach(); clearTimeout(st.chatTimer); waitingChanged(); });
        dlg.addEventListener('click', onDialogClick);
        dlg.addEventListener('submit', onDialogSubmit);
        dlg.addEventListener('change', onDialogChange);
        dlg.addEventListener('input', onDialogInput);
        bindDrop(dlg);
        bindMic(dlg);
        // Телефон: окно — по видимой части экрана, чтобы строка ввода была над клавиатурой
        if (window.visualViewport) {
          window.visualViewport.addEventListener('resize', fitViewport);
          window.visualViewport.addEventListener('scroll', fitViewport);
        }
      }
      return dlg;
    }

    function fitViewport() {
      const dlg = document.getElementById('bt-dialog');
      const vv = window.visualViewport;
      if (!dlg) return;
      if (!dlg.open || !vv || !phone()) { dlg.style.height = ''; dlg.style.top = ''; return; }
      const box = dlg.querySelector('[data-bt-msgs]');
      const atEnd = box && box.scrollHeight - box.scrollTop - box.clientHeight < 60;
      dlg.style.height = `${Math.round(vv.height)}px`;
      dlg.style.top = `${Math.round(vv.offsetTop)}px`;
      if (box && atEnd) box.scrollTop = box.scrollHeight;
    }

    function bubbles(list) {
      if (!list.length) return `<p class="muted bt-empty">${esc(t('bt.noMessages'))}</p>`;
      const media = { photo: '📷', voice: '🎤', video: '🎬', document: '📄', location: '📍', sticker: '🙂', contact: '📇' };
      return list.map((m) => `<div class="bt-msg bt-msg--${m.who}${m.deleted ? ' bt-msg--deleted' : ''}">
          <div class="bt-msg__meta">${esc({ client: t('bt.who.client'), bot: `🤖 ${t('bt.who.bot')}`, manager: `🧑‍💼 ${m.by || t('bt.who.manager')}`, system: t('bt.who.system') }[m.who] || m.who)} · ${esc(when(m.at))}${m.canDelete
            ? ` <button type="button" class="bt-msg__delbtn" data-bt-del="${m.id}" title="${esc(t('bt.del'))}" aria-label="${esc(t('bt.del'))}"${st.deleting ? ' disabled' : ''}>${st.deleting === m.id ? esc(t('bt.deleting')) : '🗑'}</button>` : ''}</div>
          ${m.deleted ? `<div class="bt-msg__del">${esc(t('bt.deleted', { name: m.deleted.by || '—', time: when(m.deleted.at) }))}</div>` : ''}
          ${m.photo ? `<img class="bt-msg__photo" src="/api/staff/bots/photo?id=${m.id}" alt="${esc(t('bt.media.photo'))}" loading="lazy" data-zoom>` : ''}
          ${m.file ? `<a class="bt-msg__file" href="/api/staff/bots/file?id=${m.id}" target="_blank" rel="noopener">📄 <span>${esc(m.file.name)}</span></a>` : ''}
          <div class="bt-msg__text">${m.media && !m.photo && !m.file ? `${media[m.media] || '📎'} ${esc(t(`bt.media.${m.media}`))}${m.text ? '<br>' : ''}` : ''}${cmdText(m) || esc(m.text).replace(/\n/g, '<br>')}</div>
          ${cmdText(m) ? '' : trLine(m)}
          ${siteLink(m)}
        </div>`).join('');
    }

    // Код брони с сайта в сообщении клиента: «JM-SN27W» в WhatsApp, «/start bk_SN27W» в Telegram (siteDrafts.js)
    const SITE_CODE = '[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}';
    const WA_CODE = new RegExp(`(?:^|[^A-Za-z0-9])JM-(${SITE_CODE})(?![A-Za-z0-9])`, 'i');
    const TG_CODE = new RegExp(`^/start\\s+bk_(${SITE_CODE})\\s*$`, 'i');
    /** «→ заявка #N» под сообщением клиента с кодом; заявки по коду нет — «🌐 JM-XXXXX» открывает поиск по коду */
    function siteLink(m) {
      if (m.who !== 'client' || m.deleted) return '';
      const text = String(m.text || '').trim();
      const found = TG_CODE.exec(text) || WA_CODE.exec(text);
      if (!found) return '';
      const code = `JM-${found[1].toUpperCase()}`;
      const r = (st.chat?.requests || []).find((x) => (x.site || []).some((y) => y.code === code));
      return r
        ? `<button type="button" class="link bt-msg__site" data-bt-req-open="${r.id}">🌐 ${esc(code)} → ${esc(t('site.link', { id: r.id }))}</button>`
        : `<button type="button" class="link bt-msg__site" data-bt-site-code="${esc(code)}">🌐 ${esc(code)} · ${esc(t('site.findCode'))}</button>`;
    }

    /** «Ответ не нужен» к последнему сообщению клиента: кто отметил (ИИ — с причиной) — серым под перепиской */
    function noReplyLine() {
      const n = st.chat?.chat?.noReply;
      if (!n) return '';
      const note = n.note || {};
      const reason = note[window.STAFF_LANG] || note.en || note.ru || Object.values(note)[0] || '—';
      const text = n.ai ? t('bt.noReply.ai', { reason }) : t('bt.noReply.by', { name: n.by || '—' });
      return `<p class="bt-noreply">${esc(text)} · ${esc(when(n.at))}</p>`;
    }

    /** Клиент нажал команду в меню бота Telegram («/language») — словами, без перевода; не команда — '' */
    function cmdText(m) {
      const c = m.who === 'client' && !m.media ? String(m.text || '').trim().match(/^\/([a-z_]+)(@\w+)?$/i) : null;
      if (!c) return '';
      const name = { start: t('bt.cmd.start'), language: t('bt.cmd.language'), lang: t('bt.cmd.language') }[c[1].toLowerCase()];
      return `<span class="muted">⚙ ${esc(name ? t('bt.cmd.menu', { name }) : t('bt.cmd.other', { cmd: `/${c[1]}` }))}</span>`;
    }

    /** Перевод сообщения на язык портала — серым под оригиналом */
    function trLine(m) {
      const tr = st.trOn ? st.chat?.tr : null;
      const v = tr?.translations?.[m.id];
      return v ? `<div class="bt-msg__tr" lang="${esc(tr.lang)}">🌐 ${esc(v).replace(/\n/g, '<br>')}</div>` : '';
    }

    /** «🌐 Перевод: вкл» в шапке и что с переводом сейчас (переводится, недоступен) */
    function trState() {
      const tr = st.chat?.tr;
      const status = !st.trOn || !tr ? ''
        : tr.error ? ` · <span class="muted">${esc(t(['ai_no_key', 'ai_limit', 'ai_no_credit', 'ai_bot_off', 'ai_bot_budget', 'ai_task_off'].includes(tr.error) ? 'bt.tr.noAi' : 'bt.tr.error'))}</span>`
          : tr.pending ? ` · <span class="muted">${esc(t('bt.tr.pending'))}</span>` : '';
      return `<button type="button" class="link bt-tr-toggle" data-bt-tr aria-pressed="${st.trOn}">🌐 ${esc(t(st.trOn ? 'bt.tr.on' : 'bt.tr.off'))}</button>${status}`;
    }

    /**
     * Главное по заявке клиента — в шапке переписки, чтобы не открывать карточку: модель и даты,
     * адрес доставки, как передать (доставка / самовывоз, время) и комментарий клиента
     * (у старых заявок отель записан там). Заявка в работе, иначе — последняя.
     * Длинный комментарий — в две строки, нажатие разворачивает.
     */
    function reqInfo(list) {
      const r = (list || []).find((x) => x.open) || (list || []).find((x) => !x.merged);
      if (!r) return '';
      const what = r.kind === 'question' ? t('bt.question') : [r.what, r.from ? `${ctx.shortDate(r.from)}–${ctx.shortDate(r.to)}` : ''].filter(Boolean).join(' · ');
      const lines = [
        `<div>📋 <b>#${r.id}</b>${what ? ` ${esc(what)}` : ''}</div>`,
        ctx.siteBlock ? ctx.siteBlock(r.site) : '',
        r.stay ? `<div>📍 ${esc(t('req.stay'))}: <b>${esc(r.stay)}</b></div>` : '',
        r.handoverTime ? `<div>${esc(t(r.handover === 'delivery' ? 'req.delivery' : r.handover === 'pickup' ? 'req.pickup' : 'req.handover', { time: r.handoverTime }))}</div>` : '',
        r.comment ? `<div class="bt-head__comment${st.headMore ? ' is-open' : ''}" data-bt-more role="button" tabindex="0">💬 ${esc(t('req.clientComment'))}: ${esc(r.comment).replace(/\n/g, '<br>')}</div>` : ''
      ].filter(Boolean).join('');
      return `<div class="bt-head__info">${lines}</div>`;
    }

    /**
     * Переписки нет, клиент оставил только телефон: телефон, «Позвонить», «WhatsApp со своего телефона»
     * и «Веду со своего номера» (отметка в заявке). С номера компании первыми не пишем (CLAUDE.md)
     */
    function contactCard(c) {
      if (!c) return '';
      if (c.hidden) return `<p class="bt-contact__hint muted">🔒 ${esc(t('bt.contactHidden'))}</p>`;
      if (!c.phone && !c.email) return '';
      const id = st.chatOpen?.request;
      const directBtn = c.direct
        ? `<span class="pill">📱 ${esc(t('bt.directOn', { name: c.direct.by || '' }))}</span>`
        : c.status === 'new' || (c.status === 'taken' && c.mine)
          ? `<button type="button" class="btn btn--small" data-bt-direct="${esc(id)}"${st.directBusy ? ' disabled' : ''}>📱 ${esc(t('bt.directMark'))}</button>` : '';
      return `<div class="bt-contact">
          <div class="bt-contact__line">${c.phone ? `📞 <b>${esc(c.phone)}</b>` : ''}${c.email ? `${c.phone ? ' · ' : ''}✉️ <a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : ''}</div>
          <div class="bt-contact__btns">
            ${c.phone ? `<a class="btn btn--small" href="tel:${esc(c.phone.replace(/[^\d+]/g, ''))}">📞 ${esc(t('bt.call'))}</a>` : ''}
            ${c.wa ? `<a class="btn btn--small" href="https://wa.me/${esc(c.wa)}" target="_blank" rel="noopener">💬 ${esc(t('bt.waOwn'))}</a>` : ''}
            ${directBtn}
          </div>
          <p class="bt-contact__hint muted">${esc(t('bt.noFirst'))}</p>
        </div>`;
    }

    /** «Веду со своего номера»: новую заявку сначала берём себе, потом — отметка «📱 с личного номера» */
    async function markDirect(id) {
      if (st.directBusy) return;
      st.directBusy = true;
      st.chatMsg = null;
      paintChat();
      try {
        if (st.chat?.contact?.status === 'new') await api('/requests/take', { body: { id } });
        await api('/requests/direct', { body: { id, channel: 'phone' } });
        if (ctx.requestsChanged) ctx.requestsChanged();
        await fetchChat();
      } catch {
        st.chatMsg = { kind: 'error', text: t('bt.failed') };
      }
      st.directBusy = false;
      paintChat({ bar: true });
    }

    /** Клиент уже пропадал после брони: «⚠ Только по предоплате» — видно сотруднику, клиенту причину не называем */
    function poHead(d) {
      const p = d?.prepayOnly;
      if (!p) return '';
      const last = p.last ? t('rq.po.last', { card: p.last.card || '', date: p.last.from ? `${p.last.from.slice(8, 10)}.${p.last.from.slice(5, 7)}` : '' }) : '';
      return `<div class="bt-head__po">⚠ <b>${esc(t('rq.po.only'))}</b>${p.times ? ` · ${esc(t('rq.po.gone', { n: p.times }))}` : ''}${last ? ` · ${esc(last)}` : ''}</div>`;
    }

    /** Клиент пришёл с рекламы «клик → WhatsApp»: какое объявление */
    function adHead(d) {
      if (!d?.ad) return '';
      return `<div class="bt-head__ad">📣 ${esc([t('rq.ad'), d.ad.title, d.ad.app].filter(Boolean).join(' · '))}</div>`;
    }

    function chatHead() {
      const d = st.chat;
      // Переписки нет (клиент не писал на номер компании или боту) — заявка, имя, главное по заявке и «закрыть»
      if (d && !d.chat && st.chatOpen?.request) {
        return `<div class="sheet__head bt-head"><div><div class="muted">#${esc(st.chatOpen.request)}${d.contact?.phoneOnly ? ` · <span class="pill">📞 ${esc(t('bt.phoneOnly'))}</span>` : ''}</div><h2>${esc(d.client || '—')}</h2>${reqInfo(d.requests)}${contactCard(d.contact)}</div>
          <div class="bt-head__btns"><button type="button" class="icon-btn icon-btn--plain" data-bt-close aria-label="${esc(t('bt.close'))}">×</button></div></div>`;
      }
      if (!d?.chat) return '';
      const c = d.chat;
      const held = c.heldBy;
      const reqs = (d.requests || []).slice(0, 4).map((r) => `<span class="pill pill--taken">#${r.id} ${esc(r.what || (r.kind === 'question' ? t('bt.question') : ''))}${r.takenBy ? ` · ${esc(r.takenBy)}` : ''}</span>`).join(' ');
      return `<div class="sheet__head bt-head">
          <div><div class="muted">${chIcon(c.channel)} ${esc(c.channel === 'telegram' ? 'Telegram' : c.line === 'work' ? `WhatsApp, ${window.trRu('рабочий телефон')}` : 'WhatsApp')}${c.phone ? ` · ${esc(c.phone)}` : ''}</div><h2>${esc(c.name || c.phone || c.key)}</h2>
            <div class="bt-head__state">${held ? `🧑‍💼 ${esc(t('bt.heldBy', { name: held.name, until: ctx.dateTime(held.until) }))}` : `🤖 ${esc(t('bt.botAnswers'))}`} · ${trState()}</div>
            ${reqs ? `<div class="bt-head__reqs">${reqs}</div>` : ''}
            ${c.quiet ? `<div class="md-status is-warn">${c.quiet.why === 'stop' ? '🔕' : '🚫'} ${esc(t(`bt.quiet.${c.quiet.why}`, { date: when(c.quiet.at) }))}</div>` : ''}${reqInfo(d.requests)}${adHead(d)}${poHead(d)}${guardLine(d)}</div>
          <div class="bt-head__btns">
            ${held ? `<button type="button" class="btn btn--small" data-bt-release>🤖 ${esc(t('bt.toBot'))}</button>` : `<button type="button" class="btn btn--small" data-bt-take>🧑‍💼 ${esc(t('bt.take'))}</button>`}
            <button type="button" class="icon-btn icon-btn--plain" data-bt-close aria-label="${esc(t('bt.close'))}">×</button>
          </div></div>`;
    }

    /**
     * Над строкой ввода: заявку клиента ведёт другой сотрудник — «Заявку #47 ведёт Джеки».
     * Владелец и админ могут «Взять себе» (заявка и уведомления — им; Джеки узнает).
     */
    function leadLine() {
      const l = st.chat?.lead;
      if (!l || l.mine) return '';
      return `<p class="bt-lead muted">👤 ${esc(t('bt.leadOther', { id: l.id, name: l.name || '—' }))}${l.canTake ? ` <button type="button" class="btn btn--small" data-bt-lead-take="${l.id}"${st.leadBusy ? ' disabled' : ''}>🤝 ${esc(t('bt.leadTake'))}</button>` : ''}</p>`;
    }

    /** «Взять себе» из переписки: заявку — себе; клиенту отдельно не пишем (имя видно в подписи) */
    async function takeLead(id) {
      const l = st.chat?.lead;
      if (!l || st.leadBusy || !window.confirm(t('bt.leadTakeAsk', { id, name: l.name || '—' }))) return;
      st.leadBusy = true;
      st.chatMsg = null;
      paintChat();
      try {
        await api('/requests/handover', { body: { id, to: 'me', tell: false } });
        st.chatMsg = { kind: 'ok', text: t('bt.leadTookOk', { id }) };
        if (ctx.requestsChanged) ctx.requestsChanged();
      } catch {
        st.chatMsg = { kind: 'error', text: t('bt.failed') };
      }
      st.leadBusy = false;
      await fetchChat();
      paintChat({ bar: true });
    }

    function inputBar() {
      const d = st.chat;
      if (!d?.canWrite) {
        const key = d?.reason === 'not_written' ? 'bt.notWritten' : d?.chat ? 'bt.cantWrite' : d?.contact?.phoneOnly ? 'bt.noChatPhone' : 'bt.noChat';
        return `<p class="muted bt-nowrite">${esc(t(key))}</p>${!d?.chat && st.chatMsg ? `<p class="md-status is-${st.chatMsg.kind}">${esc(st.chatMsg.text)}</p>` : ''}`;
      }
      return `${st.attMenu ? attMenu() : ''}${attStrip()}<form class="bt-bar" data-bt-send autocomplete="off">
          <button type="button" class="bt-round bt-round--plus bt-round--att" data-bt-att aria-expanded="${Boolean(st.attMenu)}" title="${esc(t('bt.att.btn'))}" aria-label="${esc(t('bt.att.btn'))}">📎</button>
          <textarea class="bt-bar__text" name="text" rows="1" placeholder="${esc(t('bt.typeHere'))}"></textarea>
          ${ctx.mic && ctx.mic.available() ? `<button type="button" class="bt-round bt-round--mic" data-bt-mic aria-label="${esc(t('bt.mic'))}" title="${esc(t('bt.mic'))}">🎙</button>` : ''}
          <button type="submit" class="bt-round bt-round--send" aria-label="${esc(t('bt.send'))}" title="${esc(t('bt.send'))}" disabled>↑</button>
        </form>
        <div class="bt-bar__note">${willTranslate() ? `<span class="jr-small bt-trnote">🌐 ${esc(t('bt.trNote'))}</span> ` : ''}<span class="muted jr-small">${esc(t('bt.signNote'))}</span>
          ${st.chatMsg ? `<span class="md-status is-${st.chatMsg.kind}">${esc(st.chatMsg.text)}</span>` : ''}</div>`;
    }

    /** Перевод включён и язык клиента известен — ответ уйдёт в переводе на его язык */
    const willTranslate = () => Boolean(st.trOn && st.chat?.tr?.reply?.known);

    /** Сообщение, которое сейчас переводится и отправляется: внизу переписки, пока не ушло */
    function pendingBubble() {
      const p = st.pending;
      if (!p) return '';
      return `<div class="bt-msg bt-msg--manager bt-msg--pending" aria-live="polite">
          <div class="bt-msg__meta"><span class="bt-spin" aria-hidden="true"></span> ${esc(t(p.translating ? 'bt.trSending' : 'bt.sending'))}</div>
          ${p.photos || p.files ? `<div class="bt-msg__text">${p.photos ? `📷 ${p.photos}` : ''}${p.photos && p.files ? ' · ' : ''}${p.files ? `📄 ${p.files}` : ''}</div>` : ''}
          ${p.text ? `<div class="bt-msg__text">${esc(p.text).replace(/\n/g, '<br>')}</div>` : ''}
        </div>`;
    }

    /**
     * Перерисовать окно. Шапка и сообщения — всегда; строка ввода — только когда нужно (full, bar
     * или поменялось «можно писать»), введённый текст при этом сохраняется. Строку ввода рисуем
     * до сообщений: от её высоты зависит, куда прокручивать.
     */
    function paintChat({ full = false, bar = false } = {}) {
      const dlg = dialogEl();
      const oldForm = dlg.querySelector('[data-bt-send]');
      const typed = oldForm?.elements.text.value || '';
      const hadFocus = Boolean(oldForm?.contains(document.activeElement));
      if (full || !dlg.querySelector('.bt-sheet__body')) {
        dlg.innerHTML = `<div class="sheet__body bt-sheet__body"><div data-bt-headbox></div><div class="bt-msgs" data-bt-msgs data-zoom-group></div><div data-bt-leadbox></div><div class="bt-barbox" data-bt-barbox></div><div class="bt-cat" data-bt-catbox hidden></div></div>`;
        paintCat();
      }
      dlg.querySelector('[data-bt-headbox]').innerHTML = chatHead();
      const lead = leadLine();
      const leadBox = dlg.querySelector('[data-bt-leadbox]');
      if (leadBox.innerHTML !== lead) leadBox.innerHTML = lead;
      const barBox = dlg.querySelector('[data-bt-barbox]');
      const form = barBox.querySelector('[data-bt-send]');
      if (!form || bar || Boolean(st.chat?.canWrite) !== Boolean(form)) {
        barBox.innerHTML = inputBar();
        const ta = barBox.querySelector('.bt-bar__text');
        if (ta) {
          ta.value = typed;
          updateSend(ta);
          if (hadFocus) ta.focus();
        }
      } else {
        const note = barBox.querySelector('.bt-bar__note');
        if (note) note.outerHTML = inputBar().split('</form>')[1] || '';
      }
      // Черновик из карточки заявки («📨 Предложить клиенту») — один раз, когда переписка загрузилась и строка ввода пуста
      const draftTa = st.chat && st.chatDraft ? barBox.querySelector('.bt-bar__text') : null;
      if (draftTa && !draftTa.value) { draftTa.value = st.chatDraft; st.chatDraft = ''; updateSend(draftTa); draftTa.focus(); }
      const box = dlg.querySelector('[data-bt-msgs]');
      // Как в мессенджере (и на телефоне, и на компьютере): строка ввода внизу, новые сообщения внизу
      const atEdge = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
      const list = st.chat?.messages || [];
      // Перерисовываем только при изменениях — миниатюры фото не мигают каждые 5 секунд
      const html = st.chat ? bubbles(list) + noReplyLine() + pendingBubble() : `<p class="muted bt-empty">${esc(t('app.loading'))}</p>`;
      if (html !== box.btHtml) { box.innerHTML = html; box.btHtml = html; }
      if (atEdge || full || bar) box.scrollTop = box.scrollHeight;
    }

    async function fetchChat() {
      if (!st.chatOpen) return;
      const q = `${st.chatOpen.key ? `key=${encodeURIComponent(st.chatOpen.key)}` : `request=${st.chatOpen.request}`}${st.trOn ? `&tl=${uiLang()}` : ''}`;
      try {
        st.chat = await api(`/bots/chat?${q}`);
        if (st.chat.chat && !st.chatOpen.key) st.chatOpen.key = st.chat.chat.key;
      } catch {
        st.chat = st.chat || { chat: null, messages: [], canWrite: false };
      }
      if (document.getElementById('bt-dialog')?.open) paintChat();
      clearTimeout(st.chatTimer);
      st.chatTimer = setTimeout(fetchChat, POLL_CHAT_MS);
    }

    /**
     * target — { key } или { request }; draft — готовый текст в строке ввода (например «📨 Предложить клиенту»
     * из «⛔ Вариант заняли»): сотрудник может поправить и отправить, сам ничего не уходит
     */
    function openChat(target) {
      const draft = target?.draft ? String(target.draft) : '';
      st.chatOpen = target?.key ? { key: target.key } : { request: target?.request };
      st.chat = null;
      st.chatMsg = null;
      st.chatGuardMsg = null;
      st.headMore = false;
      resetAttach();
      st.pending = null;
      st.chatDraft = draft;
      const dlg = dialogEl();
      paintChat({ full: true });
      if (!dlg.open) dlg.showModal();
      fitViewport();
      fetchChat();
    }

    const chatTarget = () => (st.chatOpen?.key ? { key: st.chatOpen.key } : { request: st.chatOpen?.request });

    /**
     * ↑ Отправить. Перевод включён — сервер сначала переводит текст на язык клиента (менеджер
     * пишет на любом языке), потом отправляет; это несколько секунд. Как в мессенджере: строка
     * ввода сразу пустая, сообщение — внизу переписки с пометкой «перевожу и отправляю…».
     * Не ушло (перевод или доставка не получились) — текст возвращается в строку ввода.
     */
    async function send(form) {
      const text = form.elements.text.value.trim();
      if ((!text && !st.attach.length) || st.sending) return;
      const translate = Boolean(text) && st.trOn;
      // Вложения уходят вместе с текстом (текст — подписью); не ушло — вернутся в строку
      const att = st.attach;
      const photos = att.filter((a) => a.kind === 'photo');
      const files = att.filter((a) => a.kind === 'file');
      const docs = att.filter((a) => a.kind === 'doc');
      const open = st.chatOpen;
      st.sending = true;
      st.chatMsg = null;
      st.attach = [];
      st.attMenu = false;
      st.pending = { text, photos: photos.length, files: files.length + docs.length, translating: translate && willTranslate() };
      form.elements.text.value = '';
      paintChat({ bar: true });
      try {
        const r = await api('/bots/chat/send', {
          body: {
            ...chatTarget(), text, translate, tl: uiLang(),
            images: photos.map((a) => a.data), files: files.map((a) => ({ name: a.name, data: a.data })), docs: docs.map((a) => a.id)
          }
        });
        // Пока отправлялось, открыли другой чат — его переписку не трогаем
        if (st.chatOpen === open) {
          st.chat = { ...st.chat, messages: r.messages, chat: r.chat, ...(r.took ? { lead: r.lead, requests: r.requests } : {}) };
          // Ответил клиенту — новая заявка стала его (как «Беру»)
          if (r.took) st.chatMsg = { kind: 'ok', text: t('bt.tookOnReply', { id: r.took }) };
          // Часть вложений не дошла (первое дошло) — сколько не ушло
          if (r.failed) st.chatMsg = { kind: 'error', text: t('bt.att.failed', { n: r.failed }) };
        }
        if (r.took && ctx.requestsChanged) ctx.requestsChanged();
        // Ответили клиенту — он больше не ждёт: число на вкладке браузера и 🔔 — сразу
        waitingChanged();
        st.pending = null;
        st.sending = false;
        paintChat({ bar: true });
      } catch (err) {
        st.pending = null;
        st.sending = false;
        if (st.chatOpen !== open) return;
        if (!st.attach.length) st.attach = att;
        st.chatMsg = { kind: 'error', text: t(SEND_ERRORS[err.code] || 'bt.failed', { n: st.chat?.attach?.maxPhotos || 10, files: st.chat?.attach?.maxFiles || 5 }) };
        paintChat({ bar: true });
        const ta = document.querySelector('#bt-dialog .bt-bar__text');
        if (ta && !ta.value.trim()) {
          ta.value = text;
          updateSend(ta);
        }
      }
      document.querySelector('#bt-dialog .bt-bar__text')?.focus();
    }

    function updateSend(ta) {
      const btn = ta.form?.querySelector('[type=submit]');
      // Пока предыдущее сообщение переводится и уходит — ↑ ждёт
      if (btn) btn.disabled = st.sending || (!ta.value.trim() && !st.attach.length);
      // Высота — по тексту (до 160 px); пустое поле — в одну строку
      ta.style.height = 'auto';
      if (ta.value) ta.style.height = `${Math.min(160, ta.scrollHeight)}px`;
    }

    function onDialogInput(event) {
      const ta = event.target.closest('.bt-bar__text');
      if (!ta) return;
      updateSend(ta);
    }

    function onDialogSubmit(event) {
      const form = event.target.closest('[data-bt-send]');
      if (!form) return;
      event.preventDefault();
      send(form);
    }

    /** Картинка из файла: createImageBitmap, иначе через data: (blob: в портале запрещён политикой безопасности) */
    async function decodePhoto(file) {
      if (window.createImageBitmap) {
        try { return await createImageBitmap(file); } catch { /* ниже — запасной способ */ }
      }
      const url = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = url;
      });
    }

    /* ------------------------------------------- 📎 Фото и файлы клиенту */

    const MB = 1024 * 1024;
    const FILE_EXT = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'txt', 'csv'];
    const maxPhotos = () => st.chat?.attach?.maxPhotos || 10;
    const maxFiles = () => st.chat?.attach?.maxFiles || 5;
    const maxFileMb = () => st.chat?.attach?.maxFileMb || 16;
    const photosIn = () => st.attach.filter((a) => a.kind === 'photo').length;
    const filesIn = () => st.attach.filter((a) => a.kind !== 'photo').length;
    /** Ошибки отправки с вложениями — понятным текстом */
    const SEND_ERRORS = {
      translate_failed: 'bt.trFailed', send_failed: 'bt.sendFailed', client_blocked: 'bt.quiet.blocked', too_many: 'bt.att.tooMany', too_big: 'bt.att.tooBigAll',
      body_too_large: 'bt.att.tooBigAll', bad_file: 'bt.att.badType', bad_image: 'bt.badPhoto', doc_not_client: 'bt.att.docNotClient',
      pdf_unavailable: 'bt.att.pdfFail'
    };
    /** Можно прикреплять: писать клиенту можно и сообщение сейчас не уходит */
    const canAttach = () => Boolean(st.chat?.canWrite) && !st.sending && Boolean(document.getElementById('bt-dialog')?.open);

    function resetAttach() {
      st.attach = [];
      st.attMenu = false;
      st.cat = null;
    }

    /** Договор клиента одной строкой: «Договор JM-2026-0012 · Honda ADV 350 1234 · 10.12–19.12» */
    const docLabel = (d) => [`${t(`dc.kind.${d.kind}`)}${d.number ? ` ${d.number}` : ''}`, [d.model, d.plate].filter(Boolean).join(' '),
      d.from ? `${ctx.shortDate(d.from)}–${ctx.shortDate(d.to)}` : ''].filter(Boolean).join(' · ');

    /** Меню 📎: фото с устройства, фото модели из каталога, договоры клиента (кому открыты «Документы»), файл */
    function attMenu() {
      const docs = st.chat?.attach?.docs || [];
      const added = new Set(st.attach.filter((a) => a.kind === 'doc').map((a) => a.id));
      return `<div class="bt-attmenu" role="menu">
          <label class="bt-attmenu__item" role="menuitem">📷 ${esc(t('bt.att.photos', { n: maxPhotos() }))}<input type="file" accept="image/*" multiple data-bt-photo hidden></label>
          <button type="button" class="bt-attmenu__item" role="menuitem" data-bt-cat>🏍 ${esc(t('bt.att.catalog'))}</button>
          ${docs.length ? `<div class="bt-attmenu__group">📑 ${esc(t('bt.att.docs'))}</div>${docs.map((d) => `<button type="button" class="bt-attmenu__item bt-attmenu__doc" role="menuitem" data-bt-doc="${d.id}"${added.has(d.id) ? ' disabled' : ''}>${esc(docLabel(d))}</button>`).join('')}` : ''}
          <label class="bt-attmenu__item" role="menuitem">📄 ${esc(t('bt.att.file', { mb: maxFileMb() }))}<input type="file" accept=".pdf,.doc,.docx,.xls,.xlsx,.txt,.csv" multiple data-bt-file hidden></label>
          ${phone() ? '' : `<p class="bt-attmenu__hint">${esc(t('bt.att.dropHint'))}</p>`}
        </div>`;
    }

    /** Что уйдёт: миниатюры фото и названия файлов, ✕ — убрать; текст из поля — подписью */
    function attStrip() {
      if (!st.attach.length) return '';
      const p = photosIn();
      const f = filesIn();
      const chips = st.attach.map((a, i) => (a.kind === 'photo'
        ? `<span class="bt-upl__ph"><img src="${a.thumb}" alt="${esc(a.name)}"><button type="button" class="bt-upl__x" data-bt-att-del="${i}" aria-label="${esc(t('bt.remove'))}" title="${esc(t('bt.remove'))}">✕</button></span>`
        : `<span class="bt-upl__file">${a.kind === 'doc' ? '📑' : '📄'} <span class="bt-upl__name">${esc(a.name)}</span><button type="button" class="bt-upl__x" data-bt-att-del="${i}" aria-label="${esc(t('bt.remove'))}" title="${esc(t('bt.remove'))}">✕</button></span>`)).join('');
      const counts = [p ? `📷 ${p}` : '', f ? `📄 ${f}` : ''].filter(Boolean).join(' · ');
      return `<div class="bt-upl"><div class="bt-upl__list">${chips}</div><div class="bt-upl__sum">${counts} · ${esc(t('bt.att.caption'))}</div></div>`;
    }

    /** Картинка → JPEG data URL не больше max px по длинной стороне; прозрачное — на белом */
    function toJpeg(src, max, quality = 0.85) {
      const w = src.naturalWidth || src.width;
      const h = src.naturalHeight || src.height;
      const scale = Math.min(1, max / Math.max(w, h));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      const g = canvas.getContext('2d');
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(src, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', quality);
    }

    const readDataUrl = (file) => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

    const isImage = (file) => /^image\//.test(file.type || '') || /\.(jpe?g|png|webp|gif|heic|heif|bmp)$/i.test(file.name || '');

    /**
     * Добавить файлы (выбор, перетаскивание, вставка): картинки — фото (уменьшаем до 1600 px, JPEG —
     * так проходит любое фото с телефона), остальное — файлом (PDF, Word, Excel, текст, до 16 МБ).
     * Лишнее сверх лимита не добавляем и говорим почему.
     */
    async function addAll(list) {
      const problems = [];
      for (const file of list) {
        if (isImage(file)) {
          if (photosIn() >= maxPhotos()) { problems.push(t('bt.att.maxPhotos', { n: maxPhotos() })); continue; }
          if (file.size > 25 * MB) { problems.push(t('bt.tooBig')); continue; }
          try {
            const src = await decodePhoto(file);
            st.attach.push({ kind: 'photo', name: file.name || 'photo.jpg', data: toJpeg(src, 1600), thumb: toJpeg(src, 160, 0.7) });
            src.close?.();
          } catch {
            problems.push(t('bt.badPhoto'));
          }
          continue;
        }
        const ext = String(file.name || '').split('.').pop().toLowerCase();
        if (!FILE_EXT.includes(ext)) { problems.push(t('bt.att.badType')); continue; }
        if (file.size > maxFileMb() * MB) { problems.push(t('bt.att.tooBig', { mb: maxFileMb() })); continue; }
        if (filesIn() >= maxFiles()) { problems.push(t('bt.att.maxFiles', { n: maxFiles() })); continue; }
        try {
          st.attach.push({ kind: 'file', name: file.name, data: await readDataUrl(file) });
        } catch {
          problems.push(t('bt.att.badType'));
        }
      }
      st.chatMsg = problems.length ? { kind: 'error', text: [...new Set(problems)].join(' ') } : null;
      paintChat({ bar: true });
    }

    /** Выбрали фото или файлы в меню 📎; другая модель в каталоге */
    async function onDialogChange(event) {
      const model = event.target.closest('[data-bt-cat-model]');
      if (model) { openCatalog(model.value); return; }
      const input = event.target.closest('[data-bt-photo], [data-bt-file]');
      const list = [...(input?.files || [])];
      if (!input) return;
      input.value = '';
      st.attMenu = false;
      if (!list.length) { paintChat({ bar: true }); return; }
      await addAll(list);
    }

    /* «🏍 Фото модели из каталога»: те же фото, что на сайте; по умолчанию — модель из заявки */

    const catQuery = () => (st.chatOpen?.key ? `key=${encodeURIComponent(st.chatOpen.key)}` : `request=${st.chatOpen?.request}`);

    async function openCatalog(model) {
      st.attMenu = false;
      const prev = st.cat;
      st.cat = { loading: true, models: prev?.models || [], model: model || null, photos: [], sel: new Set(), adding: false, error: false };
      if (!prev) paintChat({ bar: true });
      paintCat();
      const open = st.chatOpen;
      try {
        const r = await api(`/bots/chat/catalog?${catQuery()}&model=${encodeURIComponent(model || '')}`);
        if (!st.cat || st.chatOpen !== open) return;
        st.cat = { ...st.cat, loading: false, models: r.models || [], model: r.model, photos: r.photos || [] };
      } catch {
        if (!st.cat) return;
        st.cat = { ...st.cat, loading: false, error: true };
      }
      paintCat();
    }

    function catFoot() {
      const c = st.cat;
      const room = Math.max(0, maxPhotos() - photosIn());
      return `<span class="bt-cat__room">${esc(t('bt.cat.room', { n: room }))}</span>
        <button type="button" class="btn btn--primary" data-bt-cat-add${c.sel.size && !c.adding ? '' : ' disabled'}>${esc(c.adding ? t('bt.cat.adding') : t('bt.cat.add', { n: c.sel.size }))}</button>`;
    }

    function paintCat() {
      const box = document.querySelector('#bt-dialog [data-bt-catbox]');
      if (!box) return;
      const c = st.cat;
      box.hidden = !c;
      if (!c) { box.innerHTML = ''; return; }
      const models = [...c.models].sort((a, b) => String(a.type).localeCompare(String(b.type)) || a.model.localeCompare(b.model));
      const opts = models.map((m) => `<option value="${esc(m.model)}"${m.model === c.model ? ' selected' : ''}>${esc(m.model)} · ${m.count}</option>`).join('');
      const grid = c.loading ? `<p class="muted">${esc(t('app.loading'))}</p>`
        : c.error ? `<p class="md-status is-error">${esc(t('bt.failed'))}</p>`
          : !c.model ? `<p class="muted">${esc(t('bt.cat.pick'))}</p>`
            : !c.photos.length ? `<p class="muted">${esc(t('bt.cat.none'))}</p>`
              : `<div class="bt-cat__grid">${c.photos.map((ph, i) => `<button type="button" class="bt-cat__ph" data-bt-cat-pick="${i}" aria-pressed="${c.sel.has(i)}"><img src="${esc(ph.thumb)}" alt="${esc(c.model)} ${i + 1}" loading="lazy"><span class="bt-cat__tick" aria-hidden="true">✓</span></button>`).join('')}</div>`;
      box.innerHTML = `<div class="bt-cat__head"><b>🏍 ${esc(t('bt.att.catalog'))}</b><button type="button" class="btn btn--small" data-bt-cat-close aria-label="${esc(t('bt.cat.close'))}">✕</button></div>
        <label class="bt-cat__sel"><span>${esc(t('bt.cat.model'))}</span><select data-bt-cat-model>${c.model ? '' : '<option value="" selected>—</option>'}${opts}</select></label>
        <div class="bt-cat__body">${grid}</div>
        <div class="bt-cat__foot" data-bt-catfoot>${catFoot()}</div>`;
    }

    /** Отметить фото (не больше, чем осталось места до 10) — без перерисовки сетки */
    function pickCat(btn) {
      const c = st.cat;
      const i = Number(btn.dataset.btCatPick);
      if (c.sel.has(i)) c.sel.delete(i);
      else if (c.sel.size < maxPhotos() - photosIn()) c.sel.add(i);
      btn.setAttribute('aria-pressed', String(c.sel.has(i)));
      const foot = document.querySelector('#bt-dialog [data-bt-catfoot]');
      if (foot) foot.innerHTML = catFoot();
    }

    const loadImg = (src) => new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });

    /** «Добавить N фото»: фото сайта (WebP, PNG) переводим в JPEG — так их принимает WhatsApp */
    async function addCatalog() {
      const c = st.cat;
      if (!c?.sel.size || c.adding) return;
      c.adding = true;
      const foot = document.querySelector('#bt-dialog [data-bt-catfoot]');
      if (foot) foot.innerHTML = catFoot();
      const picks = [...c.sel].sort((a, b) => a - b).slice(0, Math.max(0, maxPhotos() - photosIn())).map((i) => c.photos[i]);
      let bad = 0;
      for (const [n, ph] of picks.entries()) {
        try {
          const img = await loadImg(ph.src);
          st.attach.push({ kind: 'photo', name: `${c.model} ${n + 1}.jpg`, data: toJpeg(img, 1600), thumb: toJpeg(img, 160, 0.7) });
        } catch {
          bad += 1;
        }
      }
      st.cat = null;
      paintCat();
      st.chatMsg = bad ? { kind: 'error', text: t('bt.badPhoto') } : null;
      paintChat({ bar: true });
    }

    /** Нажатия в меню 📎, в строке вложений и в каталоге. true — нажатие обработано */
    function onAttachClick(el) {
      if (el.closest('[data-bt-att]')) {
        st.attMenu = !st.attMenu;
        paintChat({ bar: true });
        return true;
      }
      const del = el.closest('[data-bt-att-del]');
      if (del) {
        st.attach.splice(Number(del.dataset.btAttDel), 1);
        st.chatMsg = null;
        paintChat({ bar: true });
        return true;
      }
      if (el.closest('[data-bt-cat]')) { openCatalog(st.chat?.attach?.models?.[0] || ''); return true; }
      if (el.closest('[data-bt-cat-close]')) { st.cat = null; paintCat(); return true; }
      const pick = el.closest('[data-bt-cat-pick]');
      if (pick && st.cat) { pickCat(pick); return true; }
      if (el.closest('[data-bt-cat-add]')) { addCatalog(); return true; }
      const doc = el.closest('[data-bt-doc]');
      if (doc) {
        const d = (st.chat?.attach?.docs || []).find((x) => String(x.id) === doc.dataset.btDoc);
        st.attMenu = false;
        if (d && !st.attach.some((a) => a.kind === 'doc' && a.id === d.id)) {
          if (filesIn() >= maxFiles()) st.chatMsg = { kind: 'error', text: t('bt.att.maxFiles', { n: maxFiles() }) };
          else st.attach.push({ kind: 'doc', id: d.id, name: d.name || `${docLabel(d)}.pdf` });
        }
        paintChat({ bar: true });
        return true;
      }
      return false;
    }

    /** Компьютер: файл можно перетащить в окно переписки или вставить скриншот (Ctrl+V) */
    function bindDrop(dlg) {
      const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
      dlg.addEventListener('dragover', (e) => {
        if (!canAttach() || !hasFiles(e)) return;
        e.preventDefault();
        dlg.classList.add('bt-drop');
      });
      dlg.addEventListener('dragleave', (e) => {
        if (!dlg.contains(e.relatedTarget)) dlg.classList.remove('bt-drop');
      });
      dlg.addEventListener('drop', (e) => {
        dlg.classList.remove('bt-drop');
        const list = [...(e.dataTransfer?.files || [])];
        if (!canAttach() || !list.length) return;
        e.preventDefault();
        addAll(list);
      });
      dlg.addEventListener('paste', (e) => {
        const list = [...(e.clipboardData?.files || [])];
        if (!canAttach() || !list.length) return;
        e.preventDefault();
        addAll(list);
      });
    }

    /** «Ждут ответа» поменялось — пересчитать число на вкладке браузера и 🔔 (не ждать 30 секунд) */
    const waitingChanged = () => { if (ctx.attentionChanged) ctx.attentionChanged(); };

    async function hold(take) {
      try {
        const r = await api(`/bots/chat/${take ? 'take' : 'release'}`, { body: chatTarget() });
        st.chat = { ...st.chat, chat: r.chat };
        waitingChanged();
      } catch { st.chatMsg = { kind: 'error', text: t('bt.failed') }; }
      paintChat();
    }

    /**
     * «🗑» у своего сообщения (владелец и админ — у любого сообщения менеджера), до 48 часов:
     * у клиента оно пропадает, в переписке остаётся зачёркнутым с пометкой «удалено»
     */
    async function removeMessage(id) {
      if (st.deleting || !window.confirm(t('bt.delAsk'))) return;
      const open = st.chatOpen;
      st.deleting = id;
      st.chatMsg = null;
      paintChat({ bar: true });
      try {
        const r = await api('/bots/chat/delete', { body: { ...chatTarget(), id } });
        if (st.chatOpen === open) st.chat = { ...st.chat, messages: r.messages };
      } catch (err) {
        if (st.chatOpen === open) st.chatMsg = { kind: 'error', text: t(err.code === 'too_old' ? 'bt.delTooOld' : err.code === 'delete_failed' ? 'bt.delFailed' : 'bt.failed') };
      }
      st.deleting = null;
      paintChat({ bar: true });
    }

    function onDialogClick(event) {
      const el = event.target;
      // Меню 📎 закрывается нажатием мимо него
      if (st.attMenu && !el.closest('.bt-attmenu') && !el.closest('[data-bt-att]')) { st.attMenu = false; paintChat({ bar: true }); }
      if (onAttachClick(el)) return;
      if (el.closest('[data-bt-close]')) { dialogEl().close(); return; }
      // Код с сайта под сообщением клиента: заявка по коду или поиск кода в «Заявках»
      const reqOpen = el.closest('[data-bt-req-open]');
      if (reqOpen) { closeChat(); ctx.openRequest(Number(reqOpen.dataset.btReqOpen)); return; }
      const siteCode = el.closest('[data-bt-site-code]');
      if (siteCode) { closeChat(); ctx.searchRequests(siteCode.dataset.btSiteCode); return; }
      if (el.closest('[data-bt-more]')) { st.headMore = !st.headMore; paintChat(); return; }
      const del = el.closest('[data-bt-del]');
      if (del) { removeMessage(Number(del.dataset.btDel)); return; }
      const leadTake = el.closest('[data-bt-lead-take]');
      if (leadTake) { takeLead(Number(leadTake.dataset.btLeadTake)); return; }
      const direct = el.closest('[data-bt-direct]');
      if (direct) { markDirect(Number(direct.dataset.btDirect)); return; }
      const gd = el.closest('[data-bt-guard]');
      if (gd) { decideGuard(gd.dataset.key, gd.dataset.btGuard, true); return; }
      if (el.closest('[data-bt-take]')) { hold(true); return; }
      if (el.closest('[data-bt-release]')) { hold(false); return; }
      if (el.closest('[data-bt-tr]')) {
        st.trOn = !st.trOn;
        saveTr(st.trOn);
        paintChat({ bar: true });
        fetchChat();
      }
    }

    /** 🎙 Нажмите и говорите (mic.js): текст — в поле */
    function bindMic(dlg) {
      if (ctx.mic) ctx.mic.bind(dlg, '[data-bt-mic]');
    }

    /* --------------------------------------------------------- События вкладки */

    function onClick(event) {
      const el = event.target;
      const v = el.closest('[data-bt-view]');
      if (v) {
        st.view = v.dataset.btView;
        if (view() === 'dialogs') ctx.dialogs().load();
        ctx.rerender();
        return true;
      }
      if (view() === 'dialogs') return ctx.dialogs().onClick(event);
      const filter = el.closest('[data-bt-filter]');
      if (filter) { st.filter = filter.dataset.btFilter; st.chats = null; ctx.rerender(); load(false); return true; }
      const gd = el.closest('[data-bt-guard]');
      if (gd) { decideGuard(gd.dataset.key, gd.dataset.btGuard); return true; }
      const chat = el.closest('[data-bt-chat]');
      if (chat) { openChat({ key: chat.dataset.btChat }); return true; }
      const req = el.closest('[data-bt-request]');
      if (req) { ctx.openRequests(); return true; }

      return false;
    }

    let searchTimer = null;
    function onInput(event) {
      if (view() === 'dialogs') return false;
      const search = event.target.closest?.('[data-bt-search]');
      if (!search) return false;
      st.q = search.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => load(false), 300);
      return true;
    }

    function onSubmit(event) {
      return view() === 'dialogs' ? ctx.dialogs().onSubmit(event) : false;
    }

    function onChange(event) {
      return view() === 'dialogs' ? Boolean(ctx.dialogs().onChange(event)) : false;
    }

    /** Открыть вкладку на нужном разделе: 'dialogs' — «Без заявки»; фильтр переписок (из карточек в «Персонале») */
    function show(v, filter = null) {
      st.view = v === 'dialogs' ? 'dialogs' : 'chats';
      if (filter && filter !== st.filter) { st.filter = filter; st.chats = null; }
    }

    return { load, render, onClick, onInput, onSubmit, onChange, canRefresh, openChat, openStaffLog, show, view };
  }

  window.STAFF_BOTS = { create };
})();
