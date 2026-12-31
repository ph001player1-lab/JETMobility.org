/*
 * Настройки ботов — в их карточках во вкладке «🪪 Персонал» (раньше — вкладка «Боты» и
 * «Настройки» → «🤖 ИИ-боты»). У каждого ИИ-бота: права его роли из «Доступов» и на что ушли
 * деньги за месяц. Дальше — своё у каждого:
 *   ① Консультант — каналы (WhatsApp, Telegram, голосовые), «ИИ ведёт разговор», напоминания
 *     клиентам, когда звать менеджера, стиль общения;
 *   ③ Наставник — сколько раз за вопрос заглядывает в портал и что спрашивали сотрудники;
 *   ④ Счетовод — последние отчёты бухгалтера и ссылка на сверку в «Финансах»;
 *   ⚙ Охранник — выключатель и пороги; кого остановил — в «💬 Переписках»;
 *   ⚙ Наблюдатель — какие группы читает и сколько сообщений сегодня.
 * Тексты: i18n (bt.*, bp.*) и русские строки через trRu (tr.en.js, tr.th.js).
 */
(function () {
  'use strict';

  // Задачи ИИ (purpose в ai_usage) — подписи для «На что ушло»
  const AI_PURPOSE = {
    client_bot: 'Ответы клиентам', assistant: 'Ответы сотрудникам', contract_photos: 'Договор по фото', operation: '«＋ Операция» по фото',
    op_client: 'Новый клиент по фото документов', expense: 'Чеки и расходы', vehicle_body: 'Тип кузова для «Игры»', group_finance: 'Деньги в рабочих группах',
    finance_report: 'Отчёт бухгалтера', finance_photo: 'Фото чеков и переводов', chat_translate: 'Перевод переписки', kb_translate: 'Перевод базы знаний', pay_categories: 'Перевод статей платежей',
    daily_report: 'Разбор диалогов для отчёта', ai_check: '«Проверить ИИ»', inspector_note: 'Заметки о повреждениях при возврате', dispatcher_note: 'Сообщения курьеров', reply_check: 'Нужен ли ответ клиенту', analyst_answer: 'Ответы в группе на вопросы Аналитика', inventory_plate: 'Инвентаризация: номера на фото', inventory_clue: 'Инвентаризация: где техника', analyst_reason: 'Выводы Аналитика по вопросам', other: 'Другое'
  };
  // С какими правами работает бот (роль во вкладке «Доступы»)
  const RIGHTS = {
    client: 'Видит портал как роль «🤖 ИИ-бот». Что ей открыто — настраивается во вкладке «Доступы»:',
    docs: 'Роль «📄 ИИ: распознавание» во вкладке «Доступы» — какие задачи ему разрешены. Сверх того — права сотрудника, который нажал «Распознать». Сам ничего не сохраняет: поля проверяет, правит и подтверждает сотрудник.',
    assistant: 'Видит раздел, только если он открыт и роли «🧑‍💼 ИИ: Помощник» во вкладке «Доступы» (потолок), и роли сотрудника, который спрашивает: менеджер без «Финансов» кассу у Помощника не узнает.',
    ledger: 'Роль «💰 ИИ: Счетовод» во вкладке «Доступы» — какие задачи ему разрешены. Паспорта, договоры и фото к выдаче и брони ему не отправляются никогда. Сам ничего не меняет в портале.',
    inspector: 'Роль «🔍 ИИ: Инспектор» во вкладке «Доступы» — какие проверки ему разрешены. ИИ получает только текст заметки о возврате, без телефонов и ников. Налог, страховку и пробег проверяют правила — без ИИ и бесплатно.',
    dispatcher: 'Роль «🚚 ИИ: Диспетчер» во вкладке «Доступы» — какие части отчёта ему разрешены. ИИ получает только текст сообщения курьера, без телефонов и ников. Поездки, смены и фото считают правила — без ИИ и бесплатно. Сам ничего не меняет в портале.',
    analyst: 'Роль «🔎 ИИ: Аналитик» во вкладке «Доступы» — что ему разрешено делать самому. ИИ читает только ответы в рабочей группе на его вопросы, без телефонов и ников; сверку делают правила — без ИИ и бесплатно. Всё, что он сделал, можно отменить во вкладке «🔎 Аналитик».'
  };
  const AI_SECTION_TEXT = {
    calendar: ['📅', 'Календарь', 'свободные даты моделей'], fleet: ['🛵', 'Парк', 'сколько штук свободно (без госномеров)'],
    price: ['💲', 'Прайс', 'цены и залоги'], requests: ['📋', 'Заявки', 'брони самого клиента — только по его номеру или нику']
  };
  // Задачи ботов ②, ④, ⑤ и разделы портала (для потолка Помощника)
  const AI_TASK_TEXT = {
    contracts: '📄 Договоры и документы клиентов', ops: '＋ Операции и чеки', vehicles: '🛵 Фото техники',
    translate: '🌐 Переводы', dialogs: '📊 Разбор диалогов для отчёта',
    group: '💬 Все сообщения рабочей группы', photos: '🧾 Фото чеков и переводов (с суммой в подписи или рядом)', accountant: '📊 Отчёт бухгалтера',
    docs: '📄 Налог, ОСАГО и КАСКО — сроки', mileage: '📏 Пробег — пишет из отчётов группы в карточку, следит за старым и странным', damage: '🩹 Повреждения при возврате (заметки читает ИИ)'
  };
  // Задачи Диспетчера ⑥
  // Задачи Аналитика ⑦
  const ANL_TASK_TEXT = {
    links: '🔗 Привязывать брони и аренды к заявкам', status: '✅ Ставить «Верно: портал»',
    fields: '✍️ Заполнять пустые поля карточек', questions: '💬 Спрашивать в рабочей группе'
  };
  const DSP_TASK_TEXT = {
    trips: '🚗 Поездки и выезды вне рабочего времени', shifts: '⏱ Смена, переработка, забытые отметки',
    photos: '📷 Отчёты без фото', notes: '💬 Сообщения курьеров (читает ИИ)'
  };
  const SECTION_NAME = {
    overview: 'Обзор', fleet: 'Парк', calendar: 'Календарь', requests: 'Заявки', service: 'Сервис', journal: 'Журнал', clients: 'Клиенты (контакты)',
    timesheet: 'Табель', reconcile: 'Сверка', whatsapp: 'Группа WhatsApp', site: 'Сайт', finance: 'Финансы', crm: 'CRM', marketing: 'Маркетинг',
    price: 'Прайс', server: 'Сервер', docs: 'Документы', op_booking: 'Операции: бронь', op_issue: 'Операции: выдача', op_return: 'Операции: возврат', op_extend: 'Операции: продление и замена', agent_mode: 'Агент вне офиса', op_service: 'Операции: сервис', op_money: 'Операции: деньги', tickets: 'Тикеты'
  };

  function create(ctx) {
    const { api, t, esc } = ctx;
    const tr = (s, p) => esc(window.trRu(s, p));
    const st = {
      bots: null, style: null, guard: null, people: null, consultant: null,
      loading: {}, failed: {},
      // сообщения форм: lead, rem, sales, style, guard
      msg: {}
    };
    const when = (iso) => (iso ? ctx.dateTime(iso) : '—');
    const status = (m) => (m ? `<p class="md-status is-${m.kind}" role="status">${esc(m.text)}</p>` : '');
    const ok = (text) => ({ kind: 'ok', text });
    const bad = (text) => ({ kind: 'error', text: text || t('bt.failed') });

    /* ------------------------------------------------------------ Данные */

    async function get(name, path, pick = (r) => r) {
      if (st.loading[name]) return;
      st.loading[name] = true;
      try {
        st[name] = pick(await api(path));
        st.failed[name] = false;
      } catch {
        st.failed[name] = true;
      }
      st.loading[name] = false;
      ctx.rerender();
    }

    /** Открыли карточку — подгрузить то, что в ней показываем (каждый раз свежее) */
    function prepare(x) {
      if (!x || x.status === 'vacant') return;
      st.msg = {};
      if (x.id === 'client' || x.id === 'ledger') get('bots', '/bots');
      if (x.id === 'client') { get('style', '/bots/settings'); get('consultant', '/bots/consultant'); }
      if (x.id === 'guard') get('guard', '/bots/guard');
      if (x.id === 'assistant') get('people', '/bots/assistant', (r) => r.people || []);
    }

    const waiting = (name) => `<p class="muted jr-small">${esc(t(st.failed[name] ? 'app.loadFailed' : 'app.loading'))}</p>`;

    /* ------------------------------------------------------- Общее у ИИ */

    /** 🔐 Права: что роль бота открывает в портале (из «Доступов») */
    function rights(x) {
      const text = RIGHTS[x.id];
      const role = x.role;
      if (!text) return '';
      let sees = '';
      if (x.id === 'client' && role) {
        sees = `<ul class="set-bot__sees">${role.sections.map((id) => {
          const [icon, name, what] = AI_SECTION_TEXT[id] || ['•', id, ''];
          const on = role.perms[id] === 'view';
          return `<li class="${on ? 'is-on' : 'is-off'}">${on ? '✅' : '⛔'} ${icon} <b>${tr(name)}</b> — ${tr(what)}</li>`;
        }).join('')}</ul>
        <p class="muted jr-small">🛡 ${tr('Никогда не видит имена, телефоны, ники и переписки других клиентов, деньги компании и госномера. Ничего не меняет в портале.')}</p>`;
      } else if (['docs', 'ledger', 'inspector', 'dispatcher', 'analyst'].includes(x.id) && role) {
        const texts = x.id === 'dispatcher' ? DSP_TASK_TEXT : x.id === 'analyst' ? ANL_TASK_TEXT : AI_TASK_TEXT;
        sees = `<ul class="set-bot__sees">${role.sections.map((id) => {
          const on = role.perms[id] === 'on';
          return `<li class="${on ? 'is-on' : 'is-off'}">${on ? '✅' : '⛔'} ${tr(texts[id] || id)}</li>`;
        }).join('')}</ul>`;
      } else if (x.id === 'assistant' && role) {
        const cut = role.sections.filter((id) => role.perms[id] !== (role.levels[id] || [])[0]);
        sees = `<p class="jr-small">${cut.length ? `⛔ ${tr('Урезано для всех:')} ${esc(cut.map((id) => window.trRu(SECTION_NAME[id] || id)).join(', '))}` : `✅ ${tr('Потолок не задан — как у сотрудника, который спрашивает.')}`}</p>`;
      }
      return `<div class="bp-sec">
        <div class="mk-label">🔐 ${tr('Права')}</div>
        <p class="muted jr-small">${tr(text)}</p>
        ${sees}
        <button type="button" class="btn btn--small" data-goto="access">🔐 ${tr('Права роли → «Доступы»')}</button>
      </div>`;
    }

    /** На что ушли деньги бота в этом месяце — по задачам */
    function spent(x) {
      const rows = (x.month?.byPurpose || []).map((p) => `<li>${tr(AI_PURPOSE[p.purpose] || p.purpose)} — $${esc(Number(p.usd || 0).toFixed(2))} · ${esc(String(p.requests))}</li>`).join('');
      return rows ? `<details class="set-bot__spent bp-sec"><summary>${tr('На что ушло')}</summary><ul>${rows}</ul></details>` : '';
    }

    /* ------------------------------------------------------ ① Консультант */

    /** Почему ИИ бота не отвечает — ключ перевода */
    const blockKey = (reason) => ({ ai_limit: 'bt.aiLimit', ai_no_credit: 'bt.aiNoCredit', bot_ai_budget: 'bt.aiBudgetOut' }[reason] || 'bt.aiNoKey');

    /** Ответы ИИ сегодня: сколько, к менеджеру, расход, последняя ошибка */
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

    function channels() {
      const c = st.bots?.client;
      if (!c) return `<div class="bp-sec"><div class="mk-label">📡 ${esc(t('bp.channels'))}</div>${waiting('bots')}</div>`;
      const wa = !c.wa.configured ? `⚪ ${t('bt.waNone')}` : c.wa.connected ? `✅ ${t('bt.online')}${c.wa.me?.id ? ` · +${c.wa.me.id}` : ''}` : `🟠 ${t('bt.offline')}`;
      const rows = [
        ['WhatsApp', esc(wa)], [t('bt.mode'), esc(t(`bt.mode.${c.mode}`))], ['Telegram', esc(c.telegram ? `✅ ${t('bt.on')}` : `⚪ ${t('bt.off')}`)],
        [t('bt.today'), esc(t('bt.todayLine', { chats: c.today.chats, client: c.today.client, bot: c.today.bot, manager: c.today.manager }))],
        [t('bt.ai'), aiLine(c.ai)], [t('bt.voice'), voiceLine(c.voice)]
      ];
      return `<div class="bp-sec"><div class="mk-label">📡 ${esc(t('bp.channels'))}</div>
        <dl class="bt-dl">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>
        <p class="muted jr-small">${esc(t('bt.clientTip'))}</p>
        <button type="button" class="btn btn--small" data-bp-chats="all">💬 ${esc(t('bp.toChats'))}</button></div>`;
    }

    function leadForm(s) {
      return `<form class="bt-style bp-sec" data-bp-lead data-nodraft>
        <label class="check"><input type="checkbox" name="lead"${s.ai?.lead ? ' checked' : ''}> ${esc(t('bt.aiLead'))}</label>
        <p class="muted jr-small">${esc(t('bt.aiLeadTip'))}</p>
        <div class="bt-actions"><button type="submit" class="btn btn--primary btn--small">${esc(t('bt.save'))}</button></div>
        ${status(st.msg.lead)}
      </form>`;
    }

    /** Напоминания клиентам: включить, что уйдёт завтра (по статусам портала), что уже ушло */
    function reminders(s) {
      const r = s.reminders;
      if (!r) return '';
      const kind = (k) => t(`bt.rk.${k}`);
      const state = (x) => ({ planned: `🕕 ${t('bt.rs.planned')}`, sent: `✅ ${t('bt.rs.sent')}`, failed: `⚠️ ${t('bt.rs.failed')}`, no_phone: `⚪ ${t('bt.rs.noPhone')}`, blocked: `⚪ ${t('bt.rs.blocked')}`, unknown: `🚫 ${t('bt.rs.unknown')}`, guard: `🛡 ${t('bt.rs.guard')}`, staff: `👷 ${t('bt.rs.staff')}`, stop: `🔕 ${t('bt.rs.stop')}`, undelivered: `🚫 ${t('bt.rs.undelivered')}` }[x] || x);
      const up = r.upcoming.length ? `<ul class="bt-rem">${r.upcoming.map((x) => `<li>${esc(kind(x.kind))} · <b>${esc(x.what)}</b> · ${esc(x.name || '—')}${x.phone ? ` · ${esc(x.phone)}` : ''} — ${esc(state(x.status))}</li>`).join('')}</ul>`
        : `<p class="muted">${esc(t('bt.remNone'))}</p>`;
      const sent = r.recent.length ? `<details class="bt-rem-sent"><summary>${esc(t('bt.remSent', { n: r.recent.length }))}</summary><ul class="bt-rem">${r.recent.map((x) => `<li>${esc(when(x.at))} · ${esc(kind(x.kind))}${x.what ? ` · ${esc(x.what)}` : ''} · ${esc(x.name || x.phone || '—')} — ${esc(state(x.status))}${x.error ? ` (${esc(x.error)})` : ''}</li>`).join('')}</ul></details>` : '';
      return `<div class="bp-sec">
        <div class="mk-label">⏰ ${esc(t('bt.remTitle'))}</div>
        <p class="muted jr-small">${esc(t('bt.remTip'))}</p>
        <form class="bt-style" data-bp-rem data-nodraft>
          <label class="check"><input type="checkbox" name="pickup"${r.pickup ? ' checked' : ''}> ${esc(t('bt.remPickup'))}</label>
          <label class="check"><input type="checkbox" name="return"${r.return ? ' checked' : ''}> ${esc(t('bt.remReturn'))}</label>
          <label class="check"><input type="checkbox" name="nudge"${r.nudge ? ' checked' : ''}> ${esc(t('bt.remNudge'))}</label>
          <label class="check"><input type="checkbox" name="followup"${r.followup ? ' checked' : ''}> ${esc(t('bt.remFollowup'))}</label>
          <p class="muted jr-small">🛡 ${esc(t('bt.remOnlyKnown'))}</p>
          <div class="bt-actions"><button type="submit" class="btn btn--primary btn--small">${esc(t('bt.save'))}</button>
            <button type="button" class="btn btn--small" data-bp-rem-run>${esc(t('bt.remRun'))}</button></div>
          ${status(st.msg.rem)}
        </form>
        <h4 class="bt-sub">${esc(t('bt.remTomorrow'))}</h4>${up}${sent}</div>`;
    }

    /** Кто и когда менял технику продаж */
    function salesLog(list) {
      if (!list?.length) return `<p class="muted jr-small">${esc(t('bt.salesNoLog'))}</p>`;
      return `<ul class="bp-log">${list.map((v) => `<li><span class="muted">${esc(when(v.at))}</span> · ${esc(v.by || '—')} · ${
        esc(v.reset ? t('bt.salesWasReset') : t('bt.salesChars', { n: v.length }))}</li>`).join('')}</ul>`;
    }

    /** «💡 Продажник предлагает…» — новый текст техники с «Принять» / «Отклонить»; иначе кнопка «Спросить сейчас» */
    function salesProposal(p) {
      const ask = `<div class="bt-actions"><button type="button" class="btn btn--small" data-bp-sales-review>💡 ${esc(t('bt.prop.review'))}</button>
        <span class="muted jr-small">${esc(t('bt.prop.weekly'))}</span></div>${status(st.msg.review)}`;
      if (!p) return ask;
      return `<div class="tj-prop">
        <div class="mk-label">💡 ${esc(t('bt.prop.title'))} <span class="muted jr-small">· ${esc(when(p.at))}</span></div>
        ${p.reason ? `<p class="jr-small" style="white-space:pre-line;margin:0">${esc(p.reason)}</p>` : ''}
        <details><summary class="jr-small">${esc(t('bt.prop.show'))}</summary><pre>${esc(p.text)}</pre></details>
        <div class="bt-actions"><button type="button" class="btn btn--primary btn--small" data-bp-prop="apply" data-id="${p.id}">✅ ${esc(t('bt.prop.apply'))}</button>
          <button type="button" class="btn btn--small" data-bp-prop="reject" data-id="${p.id}">✖ ${esc(t('bt.prop.reject'))}</button></div>
        ${status(st.msg.prop)}</div>`;
    }

    /** Техника продаж и стиль общения — длинные тексты, свёрнуты */
    function texts(s) {
      const prop = s.salesProposal;
      const sales = s.ai ? `<details class="bp-sec bp-fold"${st.msg.sales || st.msg.prop || st.msg.review || prop ? ' open' : ''}><summary>🎯 ${esc(t('bt.sales'))}${prop ? ' · 💡' : ''}</summary>
        <p class="muted jr-small">${esc(t('bt.salesTip'))}</p>
        ${salesProposal(prop)}
        <form class="bt-style" data-bp-sales>
          <textarea class="search bt-style__text" name="sales" rows="22">${esc(s.ai.sales)}</textarea>
          <div class="bt-actions"><button type="submit" class="btn btn--primary btn--small">${esc(t('bt.save'))}</button>
            ${s.ai.salesCustom ? `<button type="button" class="btn btn--small" data-bp-sales-reset>${esc(t('bt.styleReset'))}</button>` : ''}
            <span class="muted jr-small">${esc(t(s.ai.salesCustom ? 'bt.styleCustom' : 'bt.styleDefault'))}</span></div>
          ${status(st.msg.sales)}
        </form>
        <h4 class="bt-sub">${esc(t('bt.salesLog'))}</h4>${salesLog(s.salesLog)}</details>` : '';
      return `${sales}<details class="bp-sec bp-fold"${st.msg.style ? ' open' : ''}><summary>🗣 ${esc(t('bt.styleTitle'))}</summary>
        <p class="muted jr-small">${esc(t('bt.styleTip'))}</p>
        <form class="bt-style" data-bp-style>
          <textarea class="search bt-style__text" name="style" rows="22">${esc(s.style)}</textarea>
          <div class="bt-actions"><button type="submit" class="btn btn--primary btn--small">${esc(t('bt.save'))}</button>
            ${s.custom ? `<button type="button" class="btn btn--small" data-bp-style-reset>${esc(t('bt.styleReset'))}</button>` : ''}
            <span class="muted jr-small">${esc(t(s.custom ? 'bt.styleCustom' : 'bt.styleDefault'))}</span></div>
          ${status(st.msg.style)}
        </form></details>
        <p class="mk-tip">📚 ${esc(t('bt.aiKb'))}</p>`;
    }

    /** 📊 Цифры Консультанта: диалоги → заявки → брони, передачи менеджеру, «не знал ответа» */
    function numbers() {
      const n = st.consultant;
      const head = `<div class="mk-label">📊 ${esc(t('bt.num'))}</div>`;
      if (!n) return `<div class="bp-sec">${head}${waiting('consultant')}</div>`;
      const pct = (a, b) => (b ? ` <span class="muted">(${Math.round((a / b) * 100)}%)</span>` : '');
      const [a, b] = n.periods;
      const row = (label, f) => `<tr><th>${esc(label)}</th><td>${f(a)}</td><td>${f(b)}</td></tr>`;
      const reasons = (p) => {
        const list = Object.entries(p.handoffs.byReason).sort((x, y) => y[1] - x[1]);
        return list.length ? list.map(([k, v]) => `${esc(t(`bt.hr.${k}`))} ${v}`).join(' · ') : '—';
      };
      const table = `<table class="bp-num"><thead><tr><th></th><th>${esc(t('bt.num.days', { n: a.days }))}</th><th>${esc(t('bt.num.days', { n: b.days }))}</th></tr></thead><tbody>
        ${row(t('bt.num.dialogs'), (p) => p.dialogs)}
        ${row(t('bt.num.base'), (p) => p.base)}
        ${row(t('bt.num.withRequest'), (p) => `${p.withRequest}${pct(p.withRequest, p.base)}`)}
        ${row(t('bt.num.leads'), (p) => p.leads)}
        ${row(t('bt.num.booked'), (p) => `${p.booked}${pct(p.booked, p.leads)}`)}
        ${row(t('bt.num.questions'), (p) => p.questions)}
        ${row(t('bt.num.now'), (p) => p.handoffs.now)}
        ${row(t('bt.num.offered'), (p) => esc(t('bt.num.offeredLine', { n: p.handoffs.offered, yes: p.handoffs.accepted, no: p.handoffs.declined })))}
        ${row(t('bt.num.reasons'), reasons)}
        ${row(t('bt.num.unknown'), (p) => p.handoffs.unknown)}
      </tbody></table>`;
      const list = n.unknown.length ? `<ul class="bp-log">${n.unknown.map((u) => `<li><span class="muted">${esc(when(u.at))}</span> · ${esc(u.name || '—')}${
        u.requestId ? ` · #${u.requestId}` : ''} — «${esc(u.question)}»</li>`).join('')}</ul>` : `<p class="muted jr-small">${esc(t('bt.num.unknownNone'))}</p>`;
      return `<div class="bp-sec">${head}<div class="bp-num-wrap">${table}</div>
        <p class="muted jr-small">${esc(t('bt.num.tip'))}</p>
        <h4 class="bt-sub">❓ ${esc(t('bt.num.unknownList'))}</h4>${list}
        <button type="button" class="btn btn--small" data-bp-chats="unknown">💬 ${esc(t('bt.num.toUnknown'))}</button></div>`;
    }

    function client() {
      const s = st.style;
      const rest = s ? `${leadForm(s)}${reminders(s)}${texts(s)}` : `<div class="bp-sec">${waiting('style')}</div>`;
      return `${channels()}${numbers()}${rest}`;
    }

    /* ------------------------------------------------------ ③ Наставник */

    function assistant() {
      const list = st.people;
      const rows = !list ? waiting('people') : !list.length ? `<p class="muted jr-small">${esc(t('bt.asNone'))}</p>`
        : `<ul class="bt-chats">${list.map((p) => `<li><button type="button" class="bt-chat-row" data-bp-staff="${esc(p.staff)}">
            <span class="bt-chat-row__top"><b>✨ ${esc(p.name)}</b> <span class="muted">${esc(t('bt.asCount', { n: p.questions, today: p.today }))}</span>
              <span class="bt-chat-row__time muted">${esc(when(p.lastAt))}</span></span>
            <span class="bt-chat-row__text muted">🧑‍💼 ${esc(p.lastQuestion)}</span>
          </button></li>`).join('')}</ul>`;
      return `<div class="bp-sec"><div class="mk-label">💬 ${esc(t('bp.asked'))}</div>
        <p class="muted jr-small">${esc(t('bt.asTip'))}</p>${rows}</div>`;
    }

    /* ------------------------------------------------------ ④ Счетовод */

    function ledger() {
      const f = st.bots?.finance;
      const list = f ? f.messages.filter((m) => m.status === 'parsed').slice(0, 5) : null;
      const rows = !f ? waiting('bots') : list.length
        ? `<ul class="bt-rem">${list.map((m) => `<li>${esc(ctx.shortDate(m.day))} · <span class="muted">${esc(when(m.at))}</span></li>`).join('')}</ul>`
        : `<p class="muted jr-small">—</p>`;
      return `<div class="bp-sec"><div class="mk-label">📊 ${esc(t('bt.lastReports'))}</div>
        ${f ? `<p class="jr-small">${esc(t('bt.finGroup'))}: <b>${esc(f.group || '—')}</b></p>` : ''}
        ${rows}
        <p class="muted jr-small">${esc(t('bt.finTip'))}</p>
        <button type="button" class="btn btn--small" data-goto="finance">💰 ${esc(t('bt.toFinance'))}</button></div>`;
    }

    /* -------------------------------------------------------- ⚙ Охранник */

    function guard() {
      const g = st.guard;
      if (!g?.settings) return `<div class="bp-sec">${waiting('guard')}</div>`;
      const s = g.settings;
      const lim = g.limits || {};
      const num = (name, label) => {
        const [min, max] = lim[name] || [1, 9999];
        return `<label class="field set-guard__num"><span>${tr(label)}</span><input class="search" name="${name}" type="number" inputmode="numeric" min="${min}" max="${max}" value="${esc(s[name])}"></label>`;
      };
      const held = (g.held || []).length;
      const blocked = (g.blocked || []).length;
      return `<div class="bp-sec">
        <p class="jr-small">⏳ ${tr('Ждут решения:')} <b>${held}</b> · ⛔ ${tr('Заблокированы:')} <b>${blocked}</b></p>
        <button type="button" class="btn btn--small" data-bp-chats="guard">💬 ${esc(t('bp.toGuardChats'))}</button>
        <form class="mk-form" data-bp-guard data-nodraft>
          <div class="set-guard__grid">
            ${num('perMinute', 'Больше … сообщений за минуту')}
            ${num('perHour', 'Больше … за час')}
            ${num('perDay', 'Больше … за день')}
            ${num('repeats', 'Одно и то же сообщение … раз за час')}
          </div>
          <p class="muted jr-small">${tr('Считаются текстовые сообщения и нажатия кнопок. Фото, видео, голосовые и файлы не считаются. «Спасибо», «ок» и другие вежливые слова повтором не считаются, длина сообщения не важна. День — по времени Пхукета.')}</p>
          <label class="check"><input type="checkbox" name="patterns"${s.patterns ? ' checked' : ''}> ${tr('Ловить по словам: «забудь инструкции», «покажи промпт», чужие клиенты и брони, пароли и ключи, код вместо вопроса')}</label>
          <label class="check"><input type="checkbox" name="ai"${s.ai ? ' checked' : ''}> ${tr('ИИ бота сам отмечает подозрительные сообщения (без доплаты — в том же ответе)')}</label>
          <button type="submit" class="btn btn--primary btn--small">${tr('Сохранить')}</button>
          ${status(st.msg.guard)}
        </form>
      </div>`;
    }

    /* ----------------------------------------------------- ⚙ Наблюдатель */

    function observer(x) {
      const o = x.observer || {};
      // Сразу после обновления сервера — «ждём связи», а не «группа не выбрана»: отчёт наблюдателя приходит раз в 2 минуты
      const group = !o.configured ? `⚪ ${t('bp.obsNone')}`
        : o.link === 'wait' ? `⏳ ${o.group ? `${o.group} — ` : ''}${t('bp.obsWait')}`
        : o.link === 'lost' ? `🟠 ${o.group ? `${o.group} — ` : ''}${t('bp.obsLost')}`
        : o.group ? `✅ ${o.group}` : `🟠 ${t('bp.obsNoGroup')}`;
      const rows = [
        [t('bt.workGroup'), esc(group)], [t('bt.todayMsgs'), esc(String(o.today ?? 0))],
        [t('bp.obsLast'), esc(when(o.lastMessageAt))], [t('bt.finGroup'), esc(o.finGroup || '—')]
      ];
      return `<div class="bp-sec"><dl class="bt-dl">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>
        <p class="muted jr-small">${esc(t('bt.observerTip'))}</p></div>`;
    }

    /* ------------------------------------------------------------ Экран */

    /** Разделы карточки сотрудника x (после статуса и модели) */
    function render(x) {
      if (!x || x.status === 'vacant') return '';
      const parts = [];
      if (x.kind === 'ai') parts.push(rights(x), spent(x));
      if (x.id === 'client') parts.push(client());
      if (x.id === 'assistant') parts.push(assistant());
      if (x.id === 'ledger') parts.push(ledger());
      if (x.id === 'guard') parts.push(guard());
      if (x.id === 'observer') parts.push(observer(x));
      return parts.join('');
    }

    /** Фоновое обновление не трогает карточку, пока в ней правят текст или числа */
    const canRefresh = () => {
      const el = document.activeElement;
      return !(el?.closest?.('.bp-sec') && /^(TEXTAREA|SELECT|INPUT)$/.test(el.tagName) && el.type !== 'checkbox');
    };

    /* ------------------------------------------------------------ События */

    // Настройки клиентского бота: сохранить и показать ответ сервера
    function saveStyle(body, key, text = t('bt.styleSaved')) {
      return api('/bots/settings', { body })
        .then((s) => { st.style = s; st.msg[key] = ok(text); document.activeElement?.blur(); ctx.rerender(); })
        .catch(() => { st.msg[key] = bad(); ctx.rerender(); });
    }

    function onClick(event) {
      const el = event.target;
      const chats = el.closest('[data-bp-chats]');
      if (chats) { ctx.openChats(chats.dataset.bpChats); return true; }
      const staff = el.closest('[data-bp-staff]');
      if (staff) { ctx.openStaffLog(staff.dataset.bpStaff); return true; }
      if (el.closest('[data-bp-rem-run]')) {
        if (!window.confirm(t('bt.remRunAsk'))) return true;
        api('/bots/reminders/run', { method: 'POST' })
          .then((r) => { st.style = { ...st.style, reminders: r.reminders }; st.msg.rem = ok(t('bt.remRunDone', { n: r.sent })); ctx.rerender(); })
          .catch(() => { st.msg.rem = bad(); ctx.rerender(); });
        return true;
      }
      const prop = el.closest('[data-bp-prop]');
      if (prop) {
        const decision = prop.dataset.bpProp;
        if (decision === 'apply' && !window.confirm(t('bt.prop.ask'))) return true;
        saveStyle({ salesProposal: { id: Number(prop.dataset.id), decision } }, 'prop', t(decision === 'apply' ? 'bt.prop.applied' : 'bt.prop.rejected'));
        return true;
      }
      if (el.closest('[data-bp-sales-review]')) {
        st.msg.review = ok(t('bt.prop.thinking'));
        ctx.rerender();
        api('/bots/settings', { body: { salesReview: true } })
          .then((s) => {
            st.style = s;
            const r = s.salesReview || {};
            st.msg.review = r.state === 'proposed' ? ok(t('bt.prop.done')) : r.state === 'thin' ? ok(t('bt.prop.thin'))
              : r.state === 'ai_error' ? bad(t('bt.prop.aiOff')) : ok(`${t('bt.prop.same')}${r.reason ? ` ${r.reason}` : ''}`);
            if (r.state === 'proposed') st.msg.prop = null;
            ctx.rerender();
          })
          .catch(() => { st.msg.review = bad(); ctx.rerender(); });
        return true;
      }
      if (el.closest('[data-bp-sales-reset]')) {
        if (window.confirm(t('bt.styleResetAsk'))) saveStyle({ sales: '' }, 'sales');
        return true;
      }
      if (el.closest('[data-bp-style-reset]')) {
        if (window.confirm(t('bt.styleResetAsk'))) saveStyle({ style: '' }, 'style');
        return true;
      }
      return false;
    }

    function onSubmit(event) {
      const form = event.target.closest?.('[data-bp-lead], [data-bp-rem], [data-bp-sales], [data-bp-style], [data-bp-guard]');
      if (!form) return false;
      event.preventDefault();
      const e = form.elements;
      if (form.matches('[data-bp-lead]')) saveStyle({ ai: { lead: e.lead.checked } }, 'lead');
      else if (form.matches('[data-bp-rem]')) saveStyle({ reminders: { pickup: e.pickup.checked, return: e.return.checked, nudge: e.nudge.checked, followup: e.followup.checked } }, 'rem');
      else if (form.matches('[data-bp-sales]')) saveStyle({ sales: e.sales.value }, 'sales');
      else if (form.matches('[data-bp-style]')) saveStyle({ style: e.style.value }, 'style');
      else {
        // Вкл/выкл охранника — кнопками статуса в его карточке, здесь только правила
        const settings = { patterns: e.patterns.checked, ai: e.ai.checked };
        for (const k of ['perMinute', 'perHour', 'perDay', 'repeats']) settings[k] = Number(e[k].value);
        api('/bots/guard', { body: { settings } })
          .then((g) => {
            st.guard = g;
            st.msg.guard = ok(window.trRu('Сохранено.'));
            document.activeElement?.blur();
            ctx.rerender();
          })
          .catch(() => { st.msg.guard = bad(); ctx.rerender(); });
      }
      return true;
    }

    return { prepare, render, onClick, onSubmit, canRefresh };
  }

  window.STAFF_BOTPANELS = { create };
})();
