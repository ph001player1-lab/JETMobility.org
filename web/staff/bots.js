/*
 * Вкладка «Боты» (владелец и админ) и окно переписки с клиентом (из вкладки и из заявки).
 *   Сводка — клиентский бот (WhatsApp, Telegram), наблюдатель, финансовый бот, «Внимание»
 *   Диалоги — все переписки клиентов: что писал клиент, что ответил бот и менеджер
 *   Стиль общения — руководство для ИИ-менеджера (можно править)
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
      view: 'summary', data: null, chats: null, filter: 'all', q: '', style: null, styleMsg: null, aiMsg: null, remMsg: null, failed: false,
      chat: null, chatOpen: null, chatMsg: null, sending: false, image: null, timer: null, chatTimer: null,
      // Перевод переписки на язык портала (вкл. по умолчанию); ответ менеджера — на язык клиента при отправке.
      // pending — сообщение отправляется (переводится): видно внизу переписки, пока не ушло
      trOn: readTr(), pending: null
    };
    const when = (iso) => (iso ? ctx.dateTime(iso) : '—');
    const ago = (min) => (min >= 60 ? t('bt.hours', { n: Math.floor(min / 60), m: min % 60 }) : t('bt.minutes', { n: min }));
    const chIcon = (ch) => (ch === 'telegram' ? '✈️' : '🟢');
    const phone = () => window.matchMedia('(max-width: 720px)').matches;
    const uiLang = () => (['ru', 'en', 'th'].includes(window.STAFF_LANG) ? window.STAFF_LANG : 'ru');
    function readTr() {
      try { return localStorage.getItem('bt.translate') !== '0'; } catch { return true; }
    }
    function saveTr(on) {
      try { localStorage.setItem('bt.translate', on ? '1' : '0'); } catch { /* без памяти — только на этот раз */ }
    }

    /* ---------------------------------------------------------- Загрузка */

    async function load() {
      try {
        // «✨ Помощник» — журнал разговоров сотрудников с помощником вместо диалогов с клиентами
        const [data, chats] = await Promise.all([api('/bots'), st.filter === 'assistant' ? api('/bots/assistant') : api(`/bots/chats?filter=${st.filter}&q=${encodeURIComponent(st.q)}`)]);
        st.data = data;
        if (st.filter === 'assistant') { st.people = chats.people || []; st.chats = []; } else st.chats = chats.chats || [];
        st.failed = false;
      } catch {
        st.failed = true;
      }
      ctx.rerender();
      clearTimeout(st.timer);
      st.timer = setTimeout(() => { if (ctx.active()) load(); }, POLL_TAB_MS);
    }

    async function loadStyle() {
      try { st.style = await api('/bots/settings'); } catch { st.style = { style: '', custom: false }; }
      ctx.rerender();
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
    const guardButtons = (key, blocked = false) => `<div class="dc-actions bt-guard__btns">
        <button type="button" class="btn btn--small btn--primary" data-bt-guard="release" data-key="${esc(key)}"${st.guardBusy ? ' disabled' : ''}>✅ ${esc(t(blocked ? 'bt.g.unblock' : 'bt.g.release'))}</button>
        ${['day', 'week', 'month'].map((a) => `<button type="button" class="btn btn--small btn--danger" data-bt-guard="${a}" data-key="${esc(key)}"${st.guardBusy ? ' disabled' : ''}>⛔ ${esc(t(`bt.g.${a}`))}</button>`).join('')}
      </div>`;

    /** Сводка: «🛡 Охранник» — кого остановил (решите) и кого заблокировали */
    function guardCard(g) {
      if (!g || (!g.held?.length && !g.blocked?.length)) return '';
      const row = (x, blocked) => `<li class="bt-guard__i${blocked ? ' is-blocked' : ''}">
          <div>${chIcon(x.channel)} <b>${esc(x.name || x.key)}</b> <span class="muted jr-small">${esc(when(x.at))}</span></div>
          <div>${blocked ? `⛔ ${esc(t('bt.g.blockedUntil', { date: when(x.until), name: x.decidedBy || '—' }))}` : `🛡 ${esc(guardReason(x))}`}</div>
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
      if (!g) return '';
      const text = g.state === 'held' ? `🛡 ${t('bt.g.heldHere', { reason: guardReason(g) })}`
        : g.state === 'blocked' ? `⛔ ${t('bt.g.blockedHere', { date: when(g.until), name: g.decidedBy || '—' })}`
          : `✅ ${t('bt.g.trustedHere', { date: when(g.until), name: g.decidedBy || '—' })}`;
      const btns = !d.guardDecide ? '' : g.state === 'held' ? guardButtons(g.key)
        : g.state === 'blocked' ? `<div class="dc-actions"><button type="button" class="btn btn--small" data-bt-guard="release" data-key="${esc(g.key)}"${st.guardBusy ? ' disabled' : ''}>✅ ${esc(t('bt.g.unblock'))}</button></div>` : '';
      return `<div class="bt-guard-line bt-guard-line--${esc(g.state)}"><div>${esc(text)}</div>${btns}${msgLine(st.chatGuardMsg)}</div>`;
    }

    /** «Пропустить» / «Заблокировать» на день, неделю, месяц (владелец и админ) */
    async function decideGuard(key, action, inChat = false) {
      if (st.guardBusy) return;
      if (action !== 'release' && !window.confirm(t('bt.g.blockAsk', { period: t(`bt.g.${action}`) }))) return;
      st.guardBusy = true;
      if (inChat) paintChat(); else ctx.rerender();
      try {
        const r = await api('/bots/guard/decide', { body: { key, action } });
        if (st.data) st.data.guard = { held: r.held, blocked: r.blocked, trusted: r.trusted };
        if (st.chat?.chat?.key === key) st.chat = { ...st.chat, guard: r.guard };
        const msg = { kind: 'ok', text: t(action === 'release' ? 'bt.g.releasedOk' : 'bt.g.blockedOk') };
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

    /** Почему ИИ бота не отвечает — ключ перевода */
    const blockKey = (reason) => ({ ai_limit: 'bt.aiLimit', bot_ai_budget: 'bt.aiBudgetOut' }[reason] || 'bt.aiNoKey');

    /** Строка «Ответы ИИ» в сводке: включён ли, сколько ответил сегодня, к менеджеру, расход, последняя ошибка */
    function aiLine(ai) {
      if (!ai) return '—';
      if (!ai.on) return `⚪ ${esc(t('bt.aiOff'))}`;
      if (!ai.allowed) return `🟠 ${esc(t(blockKey(ai.reason)))}`;
      const err = ai.lastError && Date.now() - Date.parse(ai.lastError.at) < 86400000 ? `<br><span class="muted">⚠️ ${esc(t('bt.aiErr', { time: when(ai.lastError.at), error: ai.lastError.error }))}</span>` : '';
      return `✅ ${esc(t('bt.aiLine', { calls: ai.ok, manager: ai.manager, usd: ai.usd.toFixed(2) }))}${err}`;
    }

    /** Голосовые: распознаются на нашем сервере / модель загружается / сервис недоступен */
    function voiceLine(v) {
      if (!v?.on) return `⚪ ${esc(t('bt.voiceOff'))}`;
      if (v.ready) return `✅ ${esc(t('bt.voiceOn', { model: v.model || '' }))}`;
      if (v.error) return `🔴 ${esc(t('bt.voiceFailed', { error: v.error }))}`;
      return v.down ? `🟠 ${esc(t('bt.voiceDown'))}` : `🟠 ${esc(t('bt.voiceLoading'))}`;
    }

    function summary() {
      const d = st.data;
      if (!d) return `<div class="empty">${esc(t(st.failed ? 'app.loadFailed' : 'app.loading'))}</div>`;
      const c = d.client;
      const wa = !c.wa.configured ? `⚪ ${t('bt.waNone')}` : c.wa.connected ? `✅ ${t('bt.online')}${c.wa.me?.id ? ` · +${c.wa.me.id}` : ''}` : `🟠 ${t('bt.offline')}`;
      const o = d.observer;
      const card = (icon, title, rows, note = '') => `<section class="card bt-card"><h3>${icon} ${esc(title)}</h3><dl class="bt-dl">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>${note ? `<p class="muted jr-small">${note}</p>` : ''}</section>`;
      return `
        ${guardCard(d.guard)}
        <section class="card bt-card bt-card--att"><h3>⚠️ ${esc(t('bt.attention'))}</h3>${attention(d.attention)}
          <p class="muted jr-small">${esc(t('bt.attentionTip'))}</p></section>
        <div class="bt-grid">
          ${card('🤖', t('bt.clientBot'), [
            ['WhatsApp', esc(wa)], [t('bt.mode'), esc(t(`bt.mode.${c.mode}`))], ['Telegram', esc(c.telegram ? `✅ ${t('bt.on')}` : `⚪ ${t('bt.off')}`)],
            [t('bt.today'), esc(t('bt.todayLine', { chats: c.today.chats, client: c.today.client, bot: c.today.bot, manager: c.today.manager }))],
            [t('bt.ai'), aiLine(c.ai)],
            [t('bt.voice'), voiceLine(c.voice)]
          ], esc(t('bt.clientTip')))}
          ${card('👀', t('bt.observer'), [
            [t('bt.workGroup'), esc(o.groupSubject ? `${o.connected ? '✅' : '🟠'} ${o.groupSubject}` : '—')],
            [t('bt.todayMsgs'), esc(String(o.today?.received ?? 0))],
            [t('bt.finGroup'), esc(d.finance.group || '—')]
          ], esc(t('bt.observerTip')))}
          ${card('💰', t('bt.finBot'), [
            [t('bt.lastReports'), d.finance.messages.filter((m) => m.status === 'parsed').slice(0, 3).map((m) => esc(`${ctx.shortDate(m.day)} · ${when(m.at)}`)).join('<br>') || '—']
          ], `${esc(t('bt.finTip'))} <a href="#finance" data-bt-tab="finance">${esc(t('bt.toFinance'))}</a>`)}
          ${card('🧑‍💻', t('bt.assistant'), [[t('bt.status'), esc(t('bt.assistantSoon'))]], esc(t('bt.assistantTip')))}
        </div>`;
    }

    /** Журнал «Помощника»: кто из сотрудников что спрашивал (видно владельцу и админу) */
    function peopleView(filters) {
      const list = st.people;
      const rows = !list ? `<div class="empty">${esc(t('app.loading'))}</div>` : !list.length ? `<div class="empty">${esc(t('bt.asNone'))}</div>`
        : `<ul class="bt-chats">${list.map((p) => `<li><button type="button" class="bt-chat-row" data-bt-staff="${esc(p.staff)}">
            <span class="bt-chat-row__top"><b>✨ ${esc(p.name)}</b> <span class="muted">${esc(t('bt.asCount', { n: p.questions, today: p.today }))}</span>
              <span class="bt-chat-row__time muted">${esc(when(p.lastAt))}</span></span>
            <span class="bt-chat-row__text muted">🧑‍💼 ${esc(p.lastQuestion)}</span>
          </button></li>`).join('')}</ul>`;
      return `<div class="toolbar bt-toolbar"><div class="chips">${filters}</div></div><p class="muted jr-small">${esc(t('bt.asTip'))}</p>${rows}`;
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
          : tr.error ? ` · <span class="muted">${esc(t(['ai_no_key', 'ai_limit', 'ai_bot_off', 'ai_bot_budget', 'ai_task_off'].includes(tr.error) ? 'bt.tr.noAi' : 'bt.tr.error'))}</span>`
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
      const filters = ['all', 'waiting', 'held', 'guard', 'wa', 'tg', 'assistant'].map((f) => `<button type="button" class="chip" data-bt-filter="${f}" aria-pressed="${st.filter === f}">${esc(t(`bt.f.${f}`))}</button>`).join('');
      if (st.filter === 'assistant') return peopleView(filters);
      const list = st.chats;
      const rows = !list ? `<div class="empty">${esc(t('app.loading'))}</div>` : !list.length ? `<div class="empty">${esc(t('bt.noChats'))}</div>`
        : `<ul class="bt-chats">${list.map((c) => `<li><button type="button" class="bt-chat-row${c.waiting ? ' bt-chat-row--wait' : ''}" data-bt-chat="${esc(c.key)}">
            <span class="bt-chat-row__top"><b>${chIcon(c.channel)} ${esc(c.name || c.phone || c.key)}</b>${c.phone && c.name ? ` <span class="muted">${esc(c.phone)}</span>` : ''}
              <span class="bt-chat-row__time muted">${esc(when(c.lastAt))}</span></span>
            <span class="bt-chat-row__text muted">${esc({ client: '👤', bot: '🤖', manager: '🧑‍💼' }[c.lastWho] || '')} ${esc(c.lastText)}</span>
            <span class="bt-chat-row__tags">${c.waiting ? `<span class="pill pill--rent">${esc(t('bt.waitsReply'))}</span>` : ''}${c.heldBy ? `<span class="pill">${esc(t('bt.handles', { name: c.heldBy.name }))}</span>` : ''}${c.request ? `<span class="pill">#${c.request}</span>` : ''}</span>
          </button></li>`).join('')}</ul>`;
      return `<div class="toolbar bt-toolbar"><input class="search" type="search" placeholder="${esc(t('bt.search'))}" value="${esc(st.q)}" data-bt-search autocomplete="off"><div class="chips">${filters}</div></div>${rows}`;
    }

    function aiView(s) {
      const ai = s.ai;
      if (!ai) return '';
      const defName = ai.models.find((m) => m.id === ai.defaultModel)?.name || ai.defaultModel;
      const models = [`<option value="">${esc(t('bt.aiModelDefault', { name: defName }))}</option>`,
        ...ai.models.map((m) => `<option value="${esc(m.id)}"${ai.model === m.id ? ' selected' : ''}>${esc(m.name)}</option>`)].join('');
      return `<section class="card bt-card">
        <h3>🤖 ${esc(t('bt.aiTitle'))}</h3>
        <p class="muted jr-small">${esc(t('bt.aiTip'))}</p>
        ${!ai.keySet ? `<p class="md-status is-error">${esc(t('bt.aiNoKey'))}</p>` : ai.reason ? `<p class="md-status is-error">${esc(t(blockKey(ai.reason)))}</p>` : ''}
        <form class="bt-style" data-bt-ai-form>
          <label class="check"><input type="checkbox" name="on"${ai.on ? ' checked' : ''}> ${esc(t('bt.aiOn'))}</label>
          <label class="check"><input type="checkbox" name="lead"${ai.lead ? ' checked' : ''}> ${esc(t('bt.aiLead'))}</label>
          <p class="muted jr-small">${esc(t('bt.aiLeadTip'))}</p>
          <label class="field">${esc(t('bt.aiModel'))}<select name="model">${models}</select></label>
          <label class="field">${esc(t('bt.aiBudget'))}<input class="search bt-budget" type="number" name="budgetUsd" min="0" max="100000" step="1" inputmode="decimal" value="${esc(String(ai.budgetUsd ?? ''))}"></label>
          <p class="muted jr-small">${esc(t('bt.aiBudgetTip', { spent: Number(ai.spentUsd || 0).toFixed(2), common: ai.commonLimitUsd ?? '—', hour: ai.chatLimit?.hour ?? '—', day: ai.chatLimit?.day ?? '—' }))}</p>
          <p class="mk-tip">📚 ${esc(t('bt.aiKb'))}</p>
          <div class="bt-actions"><button type="submit" class="btn btn--primary">${esc(t('bt.save'))}</button></div>
          ${st.aiMsg ? `<p class="md-status is-${st.aiMsg.kind}" role="status">${esc(st.aiMsg.text)}</p>` : ''}
        </form></section>`;
    }

    /** Напоминания клиентам: включить, что уйдёт завтра (по статусам портала), что уже ушло */
    function remindersView(s) {
      const r = s.reminders;
      if (!r) return '';
      const kind = (k) => t(`bt.rk.${k}`);
      const status = (x) => ({ planned: `🕕 ${t('bt.rs.planned')}`, sent: `✅ ${t('bt.rs.sent')}`, failed: `⚠️ ${t('bt.rs.failed')}`, no_phone: `⚪ ${t('bt.rs.noPhone')}`, blocked: `⚪ ${t('bt.rs.blocked')}`, unknown: `🚫 ${t('bt.rs.unknown')}`, guard: `🛡 ${t('bt.rs.guard')}` }[x] || x);
      const up = r.upcoming.length ? `<ul class="bt-rem">${r.upcoming.map((x) => `<li>${esc(kind(x.kind))} · <b>${esc(x.what)}</b> · ${esc(x.name || '—')}${x.phone ? ` · ${esc(x.phone)}` : ''} — ${esc(status(x.status))}</li>`).join('')}</ul>`
        : `<p class="muted">${esc(t('bt.remNone'))}</p>`;
      const sent = r.recent.length ? `<details class="bt-rem-sent"><summary>${esc(t('bt.remSent', { n: r.recent.length }))}</summary><ul class="bt-rem">${r.recent.map((x) => `<li>${esc(when(x.at))} · ${esc(kind(x.kind))}${x.what ? ` · ${esc(x.what)}` : ''} · ${esc(x.name || x.phone || '—')} — ${esc(status(x.status))}${x.error ? ` (${esc(x.error)})` : ''}</li>`).join('')}</ul></details>` : '';
      return `<section class="card bt-card">
        <h3>⏰ ${esc(t('bt.remTitle'))}</h3>
        <p class="muted jr-small">${esc(t('bt.remTip'))}</p>
        <form class="bt-style" data-bt-rem-form>
          <label class="check"><input type="checkbox" name="pickup"${r.pickup ? ' checked' : ''}> ${esc(t('bt.remPickup'))}</label>
          <label class="check"><input type="checkbox" name="return"${r.return ? ' checked' : ''}> ${esc(t('bt.remReturn'))}</label>
          <label class="check"><input type="checkbox" name="nudge"${r.nudge ? ' checked' : ''}> ${esc(t('bt.remNudge'))}</label>
          <p class="muted jr-small">🛡 ${esc(t('bt.remOnlyKnown'))}</p>
          <div class="bt-actions"><button type="submit" class="btn btn--primary">${esc(t('bt.save'))}</button>
            <button type="button" class="btn" data-bt-rem-run>${esc(t('bt.remRun'))}</button></div>
          ${st.remMsg ? `<p class="md-status is-${st.remMsg.kind}" role="status">${esc(st.remMsg.text)}</p>` : ''}
        </form>
        <h4 class="bt-sub">${esc(t('bt.remTomorrow'))}</h4>${up}${sent}</section>`;
    }

    function styleView() {
      const s = st.style;
      if (!s) return `<div class="empty">${esc(t('app.loading'))}</div>`;
      return `${aiView(s)}${remindersView(s)}<section class="card bt-card">
        <h3>🗣 ${esc(t('bt.styleTitle'))}</h3>
        <p class="muted jr-small">${esc(t('bt.styleTip'))}</p>
        ${s.ai ? `<form class="bt-style" data-bt-handoff-form>
          <label class="field">${esc(t('bt.handoff'))}
            <textarea class="search bt-style__text bt-style__text--facts" name="handoff" rows="14">${esc(s.ai.handoff)}</textarea></label>
          <p class="muted jr-small">${esc(t('bt.handoffTip'))}</p>
          <div class="bt-actions"><button type="submit" class="btn btn--primary">${esc(t('bt.save'))}</button>
            ${s.ai.handoffCustom ? `<button type="button" class="btn" data-bt-handoff-reset>${esc(t('bt.styleReset'))}</button>` : ''}
            <span class="muted jr-small">${esc(t(s.ai.handoffCustom ? 'bt.styleCustom' : 'bt.styleDefault'))}</span></div>
          ${st.handoffMsg ? `<p class="md-status is-${st.handoffMsg.kind}" role="status">${esc(st.handoffMsg.text)}</p>` : ''}
        </form>
        <h4 class="bt-sub">${esc(t('bt.styleText'))}</h4>` : ''}
        <form class="bt-style" data-bt-style-form>
          <textarea class="search bt-style__text" name="style" rows="22">${esc(s.style)}</textarea>
          <div class="bt-actions"><button type="submit" class="btn btn--primary">${esc(t('bt.save'))}</button>
            ${s.custom ? `<button type="button" class="btn" data-bt-style-reset>${esc(t('bt.styleReset'))}</button>` : ''}
            <span class="muted jr-small">${esc(t(s.custom ? 'bt.styleCustom' : 'bt.styleDefault'))}</span></div>
          ${st.styleMsg ? `<p class="md-status is-${st.styleMsg.kind}" role="status">${esc(st.styleMsg.text)}</p>` : ''}
        </form></section>`;
    }

    function render() {
      const views = ['summary', 'chats', 'style'].map((v) => `<button type="button" class="chip" data-bt-view="${v}" aria-pressed="${st.view === v}">${esc(t(`bt.v.${v}`))}${v === 'summary' && st.data?.attention?.length ? ` · ⚠️ ${st.data.attention.length}` : ''}${v === 'summary' && st.data?.guard?.held?.length ? ` · 🛡 ${st.data.guard.held.length}` : ''}</button>`).join('');
      const body = st.view === 'chats' ? chatsView() : st.view === 'style' ? styleView() : summary();
      return `<div class="bt"><div class="chips bt-views">${views}</div>${body}</div>`;
    }

    /** Фоновое обновление не трогает вкладку, пока правят настройки ИИ или стиль общения */
    const canRefresh = () => {
      const el = document.activeElement;
      return !(st.view === 'style' && el?.closest?.('.bt form') && /^(TEXTAREA|SELECT)$|^INPUT$/.test(el.tagName) && el.type !== 'checkbox');
    };

    /* -------------------------------------------------- Окно переписки */

    function dialogEl() {
      let dlg = document.getElementById('bt-dialog');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'bt-dialog';
        dlg.className = 'sheet bt-sheet';
        document.body.append(dlg);
        dlg.addEventListener('close', () => { st.chatOpen = null; st.chat = null; st.image = null; clearTimeout(st.chatTimer); waitingChanged(); });
        dlg.addEventListener('click', onDialogClick);
        dlg.addEventListener('submit', onDialogSubmit);
        dlg.addEventListener('change', onDialogChange);
        dlg.addEventListener('input', onDialogInput);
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
          <div class="bt-msg__text">${m.media && !m.photo ? `${media[m.media] || '📎'} ${esc(t(`bt.media.${m.media}`))}${m.text ? '<br>' : ''}` : ''}${esc(m.text).replace(/\n/g, '<br>')}</div>
          ${trLine(m)}
        </div>`).join('');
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
        : tr.error ? ` · <span class="muted">${esc(t(['ai_no_key', 'ai_limit', 'ai_bot_off', 'ai_bot_budget', 'ai_task_off'].includes(tr.error) ? 'bt.tr.noAi' : 'bt.tr.error'))}</span>`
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
        r.stay ? `<div>📍 ${esc(t('req.stay'))}: <b>${esc(r.stay)}</b></div>` : '',
        r.handoverTime ? `<div>${esc(t(r.handover === 'delivery' ? 'req.delivery' : r.handover === 'pickup' ? 'req.pickup' : 'req.handover', { time: r.handoverTime }))}</div>` : '',
        r.comment ? `<div class="bt-head__comment${st.headMore ? ' is-open' : ''}" data-bt-more role="button" tabindex="0">💬 ${esc(t('req.clientComment'))}: ${esc(r.comment).replace(/\n/g, '<br>')}</div>` : ''
      ].filter(Boolean).join('');
      return `<div class="bt-head__info">${lines}</div>`;
    }

    function chatHead() {
      const d = st.chat;
      // Переписки нет (клиент не писал на номер компании или боту) — заявка, имя, главное по заявке и «закрыть»
      if (d && !d.chat && st.chatOpen?.request) {
        return `<div class="sheet__head bt-head"><div><div class="muted">#${esc(st.chatOpen.request)}</div><h2>${esc(d.client || '—')}</h2>${reqInfo(d.requests)}</div>
          <div class="bt-head__btns"><button type="button" class="icon-btn icon-btn--plain" data-bt-close aria-label="${esc(t('bt.close'))}">×</button></div></div>`;
      }
      if (!d?.chat) return '';
      const c = d.chat;
      const held = c.heldBy;
      const reqs = (d.requests || []).slice(0, 4).map((r) => `<span class="pill pill--taken">#${r.id} ${esc(r.what || (r.kind === 'question' ? t('bt.question') : ''))}${r.takenBy ? ` · ${esc(r.takenBy)}` : ''}</span>`).join(' ');
      return `<div class="sheet__head bt-head">
          <div><div class="muted">${chIcon(c.channel)} ${esc(c.channel === 'telegram' ? 'Telegram' : 'WhatsApp')}${c.phone ? ` · ${esc(c.phone)}` : ''}</div><h2>${esc(c.name || c.phone || c.key)}</h2>
            <div class="bt-head__state">${held ? `🧑‍💼 ${esc(t('bt.heldBy', { name: held.name, until: ctx.dateTime(held.until) }))}` : `🤖 ${esc(t('bt.botAnswers'))}`} · ${trState()}</div>
            ${reqs ? `<div class="bt-head__reqs">${reqs}</div>` : ''}
            ${reqInfo(d.requests)}${guardLine(d)}</div>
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
      if (!d?.canWrite) return `<p class="muted bt-nowrite">${esc(t(d?.chat ? 'bt.cantWrite' : 'bt.noChat'))}</p>`;
      return `<form class="bt-bar" data-bt-send autocomplete="off">
          <label class="bt-round bt-round--plus" title="${esc(t('bt.photo'))}" aria-label="${esc(t('bt.photo'))}">＋<input type="file" accept="image/*" data-bt-photo hidden></label>
          <textarea class="bt-bar__text" name="text" rows="1" placeholder="${esc(t(ctx.mic && ctx.mic.available() ? 'bt.mic' : 'bt.typeHere'))}"></textarea>
          ${ctx.mic && ctx.mic.available() ? `<button type="button" class="bt-round bt-round--mic" data-bt-mic aria-label="${esc(t('bt.mic'))}" title="${esc(t('bt.mic'))}">🎙</button>` : ''}
          <button type="submit" class="bt-round bt-round--send" aria-label="${esc(t('bt.send'))}" title="${esc(t('bt.send'))}" disabled>↑</button>
        </form>
        <div class="bt-bar__note">${st.image ? `📷 ${esc(st.image.name)} <button type="button" class="link" data-bt-photo-drop>${esc(t('bt.remove'))}</button> · ` : ''}${willTranslate() ? `<span class="jr-small bt-trnote">🌐 ${esc(t('bt.trNote'))}</span> ` : ''}<span class="muted jr-small">${esc(t('bt.signNote'))}</span>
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
          ${p.image ? `<div class="bt-msg__text">📷 ${esc(p.image)}</div>` : ''}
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
        dlg.innerHTML = `<div class="sheet__body bt-sheet__body"><div data-bt-headbox></div><div class="bt-msgs" data-bt-msgs data-zoom-group></div><div data-bt-leadbox></div><div class="bt-barbox" data-bt-barbox></div></div>`;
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
      const box = dlg.querySelector('[data-bt-msgs]');
      // Как в мессенджере (и на телефоне, и на компьютере): строка ввода внизу, новые сообщения внизу
      const atEdge = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
      const list = st.chat?.messages || [];
      // Перерисовываем только при изменениях — миниатюры фото не мигают каждые 5 секунд
      const html = st.chat ? bubbles(list) + pendingBubble() : `<p class="muted bt-empty">${esc(t('app.loading'))}</p>`;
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

    function openChat(target) {
      st.chatOpen = target;
      st.chat = null;
      st.chatMsg = null;
      st.chatGuardMsg = null;
      st.headMore = false;
      st.image = null;
      st.pending = null;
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
      if ((!text && !st.image) || st.sending) return;
      const translate = Boolean(text) && st.trOn;
      const image = st.image;
      const open = st.chatOpen;
      st.sending = true;
      st.chatMsg = null;
      st.pending = { text, image: image?.name || null, translating: translate && willTranslate() };
      form.elements.text.value = '';
      paintChat({ bar: true });
      try {
        const r = await api('/bots/chat/send', { body: { ...chatTarget(), text, translate, tl: uiLang(), image: image?.data || null } });
        // Пока отправлялось, открыли другой чат — его переписку не трогаем
        if (st.chatOpen === open) {
          st.chat = { ...st.chat, messages: r.messages, chat: r.chat, ...(r.took ? { lead: r.lead, requests: r.requests } : {}) };
          // Ответил клиенту — новая заявка стала его (как «Беру»)
          if (r.took) st.chatMsg = { kind: 'ok', text: t('bt.tookOnReply', { id: r.took }) };
        }
        if (r.took && ctx.requestsChanged) ctx.requestsChanged();
        // Ответили клиенту — он больше не ждёт: число на вкладке браузера и 🔔 — сразу
        waitingChanged();
        if (st.image === image) st.image = null;
        st.pending = null;
        st.sending = false;
        paintChat({ bar: true });
      } catch (err) {
        st.pending = null;
        st.sending = false;
        if (st.chatOpen !== open) return;
        st.chatMsg = { kind: 'error', text: t(err.code === 'translate_failed' ? 'bt.trFailed' : err.code === 'send_failed' ? 'bt.sendFailed' : 'bt.failed') };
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
      if (btn) btn.disabled = st.sending || (!ta.value.trim() && !st.image);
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

    /** Фото клиенту: уменьшаем до 1600 px и переводим в JPEG (так проходит любое фото с телефона, в т.ч. HEIC) */
    async function onDialogChange(event) {
      const input = event.target.closest('[data-bt-photo]');
      const file = input?.files?.[0];
      if (!file) return;
      input.value = '';
      if (file.size > 25 * 1024 * 1024) { st.chatMsg = { kind: 'error', text: t('bt.tooBig') }; paintChat(); return; }
      try {
        const src = await decodePhoto(file);
        const w = src.width || src.naturalWidth;
        const h = src.height || src.naturalHeight;
        const scale = Math.min(1, 1600 / Math.max(w, h));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(w * scale));
        canvas.height = Math.max(1, Math.round(h * scale));
        const g = canvas.getContext('2d');
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, canvas.width, canvas.height);
        g.drawImage(src, 0, 0, canvas.width, canvas.height);
        src.close?.();
        st.image = { name: file.name, data: canvas.toDataURL('image/jpeg', 0.85) };
        st.chatMsg = null;
      } catch {
        st.chatMsg = { kind: 'error', text: t('bt.badPhoto') };
      }
      paintChat({ bar: true });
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
      if (el.closest('[data-bt-close]')) { dialogEl().close(); return; }
      if (el.closest('[data-bt-more]')) { st.headMore = !st.headMore; paintChat(); return; }
      const del = el.closest('[data-bt-del]');
      if (del) { removeMessage(Number(del.dataset.btDel)); return; }
      const leadTake = el.closest('[data-bt-lead-take]');
      if (leadTake) { takeLead(Number(leadTake.dataset.btLeadTake)); return; }
      const gd = el.closest('[data-bt-guard]');
      if (gd) { decideGuard(gd.dataset.key, gd.dataset.btGuard, true); return; }
      if (el.closest('[data-bt-take]')) { hold(true); return; }
      if (el.closest('[data-bt-release]')) { hold(false); return; }
      if (el.closest('[data-bt-photo-drop]')) { st.image = null; paintChat({ bar: true }); return; }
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
      const view = el.closest('[data-bt-view]');
      if (view) {
        st.view = view.dataset.btView;
        if (st.view === 'style' && !st.style) loadStyle();
        ctx.rerender();
        return true;
      }
      const filter = el.closest('[data-bt-filter]');
      if (filter) { st.filter = filter.dataset.btFilter; st.chats = null; st.people = null; ctx.rerender(); load(); return true; }
      const staffRow = el.closest('[data-bt-staff]');
      if (staffRow) { openStaffLog(staffRow.dataset.btStaff); return true; }
      const gd = el.closest('[data-bt-guard]');
      if (gd) { decideGuard(gd.dataset.key, gd.dataset.btGuard); return true; }
      const chat = el.closest('[data-bt-chat]');
      if (chat) { openChat({ key: chat.dataset.btChat }); return true; }
      const req = el.closest('[data-bt-request]');
      if (req) { ctx.openRequests(); return true; }
      const tab = el.closest('[data-bt-tab]');
      if (tab) { event.preventDefault(); ctx.setTab(tab.dataset.btTab); return true; }
      if (el.closest('[data-bt-rem-run]')) {
        if (!window.confirm(t('bt.remRunAsk'))) return true;
        api('/bots/reminders/run', { method: 'POST' })
          .then((r) => { st.style = { ...st.style, reminders: r.reminders }; st.remMsg = { kind: 'ok', text: t('bt.remRunDone', { n: r.sent }) }; ctx.rerender(); })
          .catch(() => { st.remMsg = { kind: 'error', text: t('bt.failed') }; ctx.rerender(); });
        return true;
      }
      if (el.closest('[data-bt-handoff-reset]')) {
        if (!window.confirm(t('bt.styleResetAsk'))) return true;
        api('/bots/settings', { body: { handoff: '' } }).then((s) => { st.style = s; st.handoffMsg = { kind: 'ok', text: t('bt.styleSaved') }; ctx.rerender(); }).catch(() => null);
        return true;
      }
      if (el.closest('[data-bt-style-reset]')) {
        if (!window.confirm(t('bt.styleResetAsk'))) return true;
        api('/bots/settings', { body: { style: '' } }).then((s) => { st.style = s; st.styleMsg = { kind: 'ok', text: t('bt.styleSaved') }; ctx.rerender(); }).catch(() => null);
        return true;
      }
      return false;
    }

    let searchTimer = null;
    function onInput(event) {
      const search = event.target.closest?.('[data-bt-search]');
      if (!search) return false;
      st.q = search.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(load, 300);
      return true;
    }

    function onSubmit(event) {
      const remForm = event.target.closest?.('[data-bt-rem-form]');
      if (remForm) {
        event.preventDefault();
        const el = remForm.elements;
        api('/bots/settings', { body: { reminders: { pickup: el.pickup.checked, return: el.return.checked, nudge: el.nudge.checked } } })
          .then((s) => { st.style = s; st.remMsg = { kind: 'ok', text: t('bt.styleSaved') }; ctx.rerender(); })
          .catch(() => { st.remMsg = { kind: 'error', text: t('bt.failed') }; ctx.rerender(); });
        return true;
      }
      const aiForm = event.target.closest?.('[data-bt-ai-form]');
      if (aiForm) {
        event.preventDefault();
        const el = aiForm.elements;
        api('/bots/settings', { body: { ai: { on: el.on.checked, lead: el.lead.checked, model: el.model.value, budgetUsd: el.budgetUsd.value } } })
          .then((s) => { st.style = s; st.aiMsg = { kind: 'ok', text: t('bt.styleSaved') }; document.activeElement?.blur(); ctx.rerender(); load(); })
          .catch(() => { st.aiMsg = { kind: 'error', text: t('bt.failed') }; ctx.rerender(); });
        return true;
      }
      const handoffForm = event.target.closest?.('[data-bt-handoff-form]');
      if (handoffForm) {
        event.preventDefault();
        api('/bots/settings', { body: { handoff: handoffForm.elements.handoff.value } })
          .then((s) => { st.style = s; st.handoffMsg = { kind: 'ok', text: t('bt.styleSaved') }; document.activeElement?.blur(); ctx.rerender(); })
          .catch(() => { st.handoffMsg = { kind: 'error', text: t('bt.failed') }; ctx.rerender(); });
        return true;
      }
      const form = event.target.closest?.('[data-bt-style-form]');
      if (!form) return false;
      event.preventDefault();
      api('/bots/settings', { body: { style: form.elements.style.value } })
        .then((s) => { st.style = s; st.styleMsg = { kind: 'ok', text: t('bt.styleSaved') }; document.activeElement?.blur(); ctx.rerender(); })
        .catch(() => { st.styleMsg = { kind: 'error', text: t('bt.failed') }; ctx.rerender(); });
      return true;
    }

    return { load, render, onClick, onInput, onSubmit, canRefresh, openChat };
  }

  window.STAFF_BOTS = { create };
})();
