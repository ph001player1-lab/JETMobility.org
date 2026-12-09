/*
 * Вкладка «Настройки» (только админ): связь (Telegram, WhatsApp-бот для
 * клиентов, наблюдатель рабочей группы), домены и сертификаты, ключи
 * («задан / не задан» — сами ключи только на сервере), сервисы и оплаты
 * с напоминаниями в Telegram, модель ИИ для «＋ Операция» и лимит расходов,
 * скидки (порог одобрения, куда слать запросы, список причин).
 * Сервер — itSettings.js; WhatsApp — те же адреса /wabot и /wa, что раньше
 * были в «Маркетинге» и «Журнале» (там теперь ссылка сюда).
 */
(function () {
  'use strict';

  const VIEWS = [['links', trRu('🔌 Связь')], ['pay', trRu('💳 Сервисы и оплаты')], ['domains', trRu('🌐 Домены и сайты')], ['site', trRu('📞 Сайт: контакты')], ['kb', trRu('📚 База знаний')], ['keys', trRu('🔑 Ключи')], ['ai', trRu('🤖 ИИ-боты')], ['disc', trRu('💸 Скидки')], ['cats', trRu('💰 Статьи платежей')], ['rent', trRu('🕓 Расчётный час')], ['care', trRu('🔧 ТО техники')], ['reports', trRu('📊 Отчёты')], ['tasks', trRu('🗂 Внутренние заявки')], ['look', trRu('🎨 Вид портала')], ['backup', trRu('💾 Резервная копия')]];
  // Владелец (не админ) видит в «Настройках» контакты сайта, базу знаний, статьи платежей, ТО техники (с «Подготовкой к выдаче»), отчёты и резервную копию
  const OWNER_VIEWS = ['site', 'kb', 'cats', 'care', 'reports', 'backup'];
  const KB_LANG = { en: 'EN', th: 'TH', zh: '中文' };
  const KIND = { server: trRu('🖥 Сервер'), domain: trRu('🌐 Домен'), subscription: trRu('🔁 Подписка'), service: trRu('🧩 Сервис'), other: trRu('📦 Другое') };
  const PERIOD = { month: trRu('в месяц'), quarter: trRu('в квартал'), half: trRu('раз в полгода'), year: trRu('в год'), once: trRu('разово') };
  const AHEAD = { month: trRu('месяц'), quarter: trRu('квартал'), half: trRu('полгода'), year: trRu('год') };
  const STATE = { overdue: trRu('просрочено'), today: trRu('сегодня'), soon: trRu('скоро'), ok: '', nodate: trRu('нет даты'), off: trRu('выключен') };
  // Типовые сервисы — добавить разом и заполнить суммы и даты
  const TEMPLATES = [
    { name: trRu('Сервер (VPS)'), kind: 'server', period: 'month', currency: 'USD' },
    { name: trRu('Домен jetmobility.org'), kind: 'domain', period: 'year', currency: 'USD', domain: 'jetmobility.org' },
    { name: trRu('Домен kokoncar.com'), kind: 'domain', period: 'year', currency: 'USD', domain: 'kokoncar.com' },
    { name: trRu('ИИ — Anthropic API (Claude)'), kind: 'subscription', period: 'month', currency: 'USD', url: 'https://console.anthropic.com' },
    { name: trRu('Почта — Resend'), kind: 'subscription', period: 'month', currency: 'USD', url: 'https://resend.com' },
    { name: trRu('WS.Автопрокат'), kind: 'subscription', period: 'month', currency: 'RUB' }
  ];
  const ERR = {
    bad_number: trRu('Число вне границ — проверьте пороги охранника.'),
    name_required: trRu('Укажите название.'), bad_cost: trRu('Сумма — числом.'), bad_amount: trRu('Сумма оплаты — числом больше нуля.'), bad_date: trRu('Дата — в формате ДД.ММ.ГГГГ.'),
    bad_url: trRu('Ссылка должна начинаться с https://'), unknown_service: trRu('Сервис не найден — обновите страницу.'), unknown_payment: trRu('Оплата не найдена — обновите страницу.'),
    phone_required: trRu('Нужен хотя бы один телефон.'), bad_phone: trRu('Телефон — от 8 до 15 цифр, с кодом страны.'), bad_whatsapp: trRu('WhatsApp — номер с кодом страны (8–15 цифр).'),
    bad_telegram: trRu('Telegram — имя без @ (латиница, цифры, _; от 5 символов).'), bad_map: trRu('Точка на карте: широта и долгота числами.'),
    map_not_found: trRu('Не нашёл точку в ссылке. Откройте место в Google Maps, нажмите «Поделиться» и вставьте ссылку — или впишите широту и долготу.'),
    owner_or_admin_only: trRu('Только владелец и админ.'),
    bad_days: trRu('Выберите, когда ставить заявку: от 0 до 3 дней до выдачи.'), no_types: trRu('Отметьте хотя бы один тип техники.'),
    title_required: trRu('Напишите заголовок.'), body_required: trRu('Напишите текст.'), unknown_item: trRu('Пункт не найден — обновите страницу.'), too_many: trRu('Пунктов уже 200 — удалите лишние.'), bad_price: trRu('Цена — целое число от 0 до 100 000.'),
    mail_off: trRu('Почта портала не настроена (ключ Resend) — письмо не ушло. Скачайте копию кнопкой.'),
    no_recipients: trRu('Ни у одного владельца или админа не указана почта в «Доступах».'),
    send_failed: trRu('Письмо не ушло — подробности в истории ниже. Скачайте копию кнопкой.'),
    bad_model: trRu('Выберите модель из списка.'), bad_limit: trRu('Лимит — числом (0 — без лимита).'), admin_only: trRu('Только для админа.'),
    bad_invite: trRu('Это не ссылка-приглашение WhatsApp (нужна https://chat.whatsapp.com/…) или она уже не действует.'),
    join_failed: trRu('Бот не смог вступить в группу: ссылку сбросили или в группу пускают только по одобрению админа.'),
    telegram_off: trRu('Telegram-бот не подключён.'), not_connected: trRu('WhatsApp-бот не подключён.'),
    bad_percent: trRu('Процент — числом от 0 до 100.'), bad_channels: trRu('Выберите, куда слать запросы.'), no_reasons: trRu('Нужна хотя бы одна причина.'),
    no_tg_group: trRu('Рабочая группа Telegram не привязана (/bind в группе).'),
    not_waiting_for_link: trRu('Код можно получить, только пока показывается QR-код.'), unknown_group: trRu('Группа не найдена — обновите страницу.'), wabot_unreachable: trRu('Бот не отвечает на сервере.'),
    bad_link: trRu('Это не ссылка на Google-таблицу (нужна https://docs.google.com/spreadsheets/d/…).'),
    bad_interval: trRu('Интервал: км — от 100 до 100 000, месяцы — от 1 до 24.'),
    bad_list: trRu('Список не сохранился — обновите страницу.'),
    no_telegram_id: trRu('Ваш Telegram не привязан — боту некуда прислать отчёт.'),
    rep_no_start: trRu('Бот не смог написать вам: откройте бота в Telegram, нажмите «Старт» и попробуйте ещё раз.'),
    rep_send_failed: trRu('Telegram не принял сообщение — попробуйте ещё раз через минуту.'), bad_time: trRu('Время — в формате ЧЧ:ММ.')
  };

  function create(ctx) {
    const { api, esc } = ctx;
    const st = { view: 'links', data: null, kb: null, kbEdit: null, kbMsg: null, delMsg: null, wabot: null, wa: null, failed: false, editing: null, paying: null, msg: null, linkMsg: null, checking: false, busy: false };
    const num = (n, digits = 0) => new Intl.NumberFormat(window.STAFF_LOCALE || 'ru-RU', { maximumFractionDigits: digits }).format(n || 0);
    const dmy = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '—');
    const phoneText = (id) => (id ? `+${String(id).split(/[:@]/)[0]}` : '—');
    // «Проверить запись» Google-таблицы бухгалтера: что не так
    const FIN_SHEET_ERR = {
      no_robot: trRu('На сервере нет ключа Google — запись выключена.'), no_sheet: trRu('Сначала вставьте ссылку на таблицу.'),
      no_access: trRu('Нет доступа: добавьте почту робота в таблицу как «Редактор» и проверьте ещё раз.'),
      not_found: trRu('Таблица не найдена — проверьте ссылку.'), failed: trRu('Google не ответил — попробуйте ещё раз через минуту.')
    };
    const errText = (err) => ERR[err?.code] || (String(err?.code || '').startsWith('fin_') && FIN_SHEET_ERR[err.code.slice(4)]) || trRu('Не получилось. Попробуйте ещё раз.');
    /** Пункты выбора группы; выбранная видна всегда — даже если WhatsApp пока не отдал список групп */
    const groupOptions = (list, selected, selectedName, mark = () => '') => {
      const items = (list || []).map((g) => `<option value="${esc(g.id)}"${g.id === selected ? ' selected' : ''}>${esc(`${g.subject} (${g.size})`)}${mark(g)}</option>`);
      if (selected && !(list || []).some((g) => g.id === selected)) items.unshift(`<option value="${esc(selected)}" selected>${esc(selectedName || trRu('текущая группа'))}</option>`);
      return items.join('');
    };
    const groupName = (list, id) => (list || []).find((g) => g.id === id)?.subject || null;
    const staleNote = (w) => (w?.groupsStale ? ('<p class="note">⏳ WhatsApp ' + trRu('временно не отдаёт список групп (так бывает после перезапуска). Показан последний известный список — настройки на месте, список обновится сам.') + '</p>') : '');

    // Владелец видит в «Настройках» только контакты сайта и резервную копию; админ — всё
    const onlySite = () => !ctx.isAdmin();

    // Начали править статьи платежей — фоновое обновление вкладки не сотрёт ввод
    document.addEventListener('input', (event) => {
      const form = event.target.closest?.('.set [data-set-cats]');
      if (form && !st.catRows) st.catRows = readCats(form);
    }, true);

    async function load() {
      try {
        if (onlySite()) {
          if (!OWNER_VIEWS.includes(st.view)) st.view = 'site';
          const [site, backup, kb, care, cats, reports] = await Promise.all([api('/site-contacts'), api('/backup').catch(() => null), api('/kb').catch(() => null), api('/settings/care').catch(() => null),
            api('/pay-categories').catch(() => null), api('/settings/reports').catch(() => null)]);
          Object.assign(st, { site, backup, kb, care, cats, reports });
        } else {
          const [data, wabot, wa, site, tasks, look, backup, office, kb, finSheet, care, cats, reports, guard] = await Promise.all([api('/settings'), api('/wabot').catch(() => null), api('/wa').catch(() => null), api('/site-contacts').catch(() => null), api('/settings/tasks').catch(() => null), api('/prefs/staff').catch(() => null), api('/backup').catch(() => null), api('/office-net').catch(() => null), api('/kb').catch(() => null),
            api('/settings/fin-sheet').catch(() => null), api('/settings/care').catch(() => null), api('/pay-categories').catch(() => null), api('/settings/reports').catch(() => null), api('/bots/guard').catch(() => null)]);
          Object.assign(st, { data, wabot, wa, site, tasks, look, backup, office, kb, finSheet, care, cats, reports, guard });
        }
        st.failed = false;
      } catch {
        st.failed = true;
      }
      ctx.rerender();
    }

    /** Пока идёт привязка по QR — обновляем каждые 5 секунд (код меняется) */
    let ticks = 0;
    async function tick() {
      ticks++;
      const d = st.data?.discounts;
      if (st.view === 'disc' && d?.tgLink) {
        const fresh = await api('/settings').then((r) => r.discounts).catch(() => null);
        // Код ссылки израсходован — группу привязали; истёк — просто убираем ссылку
        if (fresh && !fresh.tgLink) {
          const bound = Date.now() < Date.parse(d.tgLink.until);
          st.data.discounts = fresh;
          st.msg = bound ? { kind: 'ok', text: `${trRu('Группа Telegram привязана:')} «${fresh.tgTitle || trRu('без названия')}».` } : { kind: 'error', text: trRu('Ссылка устарела — нажмите «Привязать группу» ещё раз.') };
          ctx.rerender();
        }
        return;
      }
      const linking = [st.wabot, st.wa].some((w) => w && ['qr', 'connecting', 'starting'].includes(w.status));
      if (st.view !== 'links' || (!linking && ticks % 12)) return;
      const [wabot, wa] = await Promise.all([api('/wabot').catch(() => st.wabot), api('/wa').catch(() => st.wa)]);
      st.wabot = wabot;
      st.wa = wa;
      if (canRefresh()) ctx.rerender();
    }

    /** Пока что-то вводят — фоновое обновление не трогает вкладку */
    function canRefresh() {
      const view = document.querySelector('.set');
      return !st.editing && !st.paying && !st.kbEdit && !st.catRows && !view?.querySelector('form[data-dirty]')
        && !(view && view.contains(document.activeElement) && document.activeElement.matches('input, select, textarea'));
    }

    function status(msg) {
      return msg ? `<p class="md-status is-${msg.kind}" role="status">${esc(msg.text)}</p>` : '';
    }

    function render() {
      if (st.failed) return ('<div class="set"><div class="card empty">' + trRu('Не удалось загрузить настройки. Обновите страницу.') + '</div></div>');
      if (onlySite()) {
        if (!st.site) return ('<div class="set"><div class="card empty">' + trRu('Загрузка…') + '</div></div>');
        const own = VIEWS.filter(([id]) => OWNER_VIEWS.includes(id)).map(([id, title]) => `<button type="button" class="chip" data-set-view="${id}" aria-pressed="${st.view === id}">${esc(title)}</button>`).join('');
        return `<div class="set"><div class="chips set-views">${own}</div>${st.view === 'backup' ? renderBackup() : st.view === 'kb' ? renderKb() : st.view === 'care' ? renderCare() : st.view === 'cats' ? renderCats() : st.view === 'reports' ? renderReports() : renderSite()}</div>`;
      }
      if (!st.data) return ('<div class="set"><div class="card empty">' + trRu('Загрузка…') + '</div></div>');
      const d = st.data;
      const overdue = d.services.filter((s) => s.state === 'overdue').length;
      const soon = d.services.filter((s) => s.state === 'today' || s.state === 'soon').length;
      const badge = (id) => {
        if (id === 'pay' && (overdue || soon)) return ` <span class="set-dot set-dot--${overdue ? 'bad' : 'warn'}">${overdue || soon}</span>`;
        if (id === 'domains' && [...d.domains.domains, ...d.domains.hosts].some((x) => x.days !== null && x.days <= 30)) return ' <span class="set-dot set-dot--warn">!</span>';
        if (id === 'keys' && d.keys.some((k) => k.required && !k.set)) return ' <span class="set-dot set-dot--bad">!</span>';
        return '';
      };
      const chips = VIEWS.map(([id, title]) => `<button type="button" class="chip" data-set-view="${id}" aria-pressed="${st.view === id}">${esc(title)}${badge(id)}</button>`).join('');
      let body = '';
      if (st.view === 'links') body = renderLinks();
      if (st.view === 'pay') body = renderPay();
      if (st.view === 'domains') body = renderDomains();
      if (st.view === 'site') body = renderSite();
      if (st.view === 'keys') body = renderKeys();
      if (st.view === 'ai') body = renderAi();
      if (st.view === 'disc') body = renderDiscounts();
      if (st.view === 'tasks') body = renderTasks();
      if (st.view === 'reports') body = renderReports();
      if (st.view === 'rent') body = renderCheckout();
      if (st.view === 'care') body = renderCare();
      if (st.view === 'cats') body = renderCats();
      if (st.view === 'look') body = renderLook();
      if (st.view === 'backup') body = renderBackup();
      if (st.view === 'kb') body = renderKb();
      return `<div class="set"><div class="chips set-views">${chips}</div>${body}</div>`;
    }

    /* ------------------------------------------------------------ Связь */

    function renderLinks() {
      return `${renderMap()}${renderTelegram()}${renderWabot()}${renderObserver()}${renderFinSheet()}${status(st.linkMsg)}`;
    }

    /** Google-таблица бухгалтера: портал пишет туда каждый Daily Report своим роботом (служебный аккаунт Google) */
    function renderFinSheet() {
      const f = st.finSheet;
      if (!f) return '';
      const robot = f.robot
        ? `<p>${trRu('Почта робота портала:')} <code class="set-code">${esc(f.robot)}</code> <button type="button" class="btn btn--small" data-set-copy="${esc(f.robot)}">📋 ${trRu('Копировать')}</button></p>`
        : `<p class="warn">${trRu('На сервере нет ключа Google (google-sa.json) — запись в таблицу выключена.')}</p>`;
      return `<section class="card set-sec" id="set-finsheet"><h3>📒 ${trRu('Google-таблица бухгалтера (Daily Report)')}</h3>
        <p class="mk-tip">${trRu('Каждый сохранённый Daily Report портал пишет в эту таблицу: вкладка на день «Daily Report 01.12.2026», раскладка как в её Excel. Только из портала в таблицу — правки в таблице портал не читает.')}</p>
        <ol class="jr-steps"><li>${trRu('Откройте таблицу → «Настройки доступа».')}</li><li>${trRu('Добавьте почту робота (ниже) как «Редактор».')}</li>
          <li>${trRu('Вставьте ссылку на таблицу → «Сохранить» → «Проверить запись».')}</li>
          <li>${trRu('Закройте доступ «всем, у кого есть ссылка» — оставьте владельца, бухгалтера, админа и робота.')}</li></ol>
        ${robot}
        <form class="mk-form" data-set-finsheet data-nodraft>
          <label class="field"><span>${trRu('Ссылка на таблицу')}</span><input class="search" name="link" value="${esc(f.link || '')}" placeholder="https://docs.google.com/spreadsheets/d/…"></label>
          <button type="submit" class="btn btn--small">${trRu('Сохранить')}</button>
        </form>
        ${f.id ? `<div class="set-actions"><button type="button" class="btn btn--small" data-set-finsheet-check${st.busy ? ' disabled' : ''}>✍️ ${trRu('Проверить запись')}</button>
          ${f.waiting ? `<span class="muted jr-small">${trRu('Ждут записи дней:')} ${f.waiting}</span>` : ''}</div>` : ''}
        ${status(st.finMsg)}
      </section>`;
    }

    /** Все связи на одном экране: что и куда пишется, где это настроить */
    function renderMap() {
      const tg = st.data.telegram;
      const d = st.data.discounts || {};
      const w = st.wabot && st.wabot.reachable !== false && st.wabot.status === 'connected' ? st.wabot : null;
      const set = w?.settings || {};
      const o = st.wa && st.wa.reachable && st.wa.status === 'connected' ? st.wa : null;
      const q = (name) => `«${esc(name)}»`;
      const off = ('<span class="muted">' + trRu('никуда') + '</span>');
      const list = (parts) => { const p = parts.filter(Boolean); return p.length ? p.join(' + ') : off; };
      const tgGroup = tg.groupBound ? `Telegram ${q(tg.groupTitle || trRu('рабочая группа'))}` : null;
      const waName = (id, name) => (id ? `WhatsApp ${q(name || groupName(w?.groups, id) || trRu('группа'))}` : null);
      // Заявки: в группу WhatsApp (если выбрана) и/или в Telegram (без группы WhatsApp — всегда)
      const reqWa = w ? waName(w.groupId, w.groupSubject) : null;
      const reqTg = tgGroup && (!reqWa || set.telegramCopy) ? tgGroup : null;
      const discTg = (d.channels === 'tg' || d.channels === 'both') && d.tgChat ? `Telegram ${q(d.tgTitle || trRu('группа'))}` : null;
      const discWa = (d.channels === 'wa' || d.channels === 'both') && d.waGroup ? waName(d.waGroup) : null;
      const rows = [
        [trRu('📨 Заявки клиентов (сайт, боты)'), list([reqWa, reqTg]), 'set-wabot'],
        [trRu('🚗 События парка (выдача, возврат, бронь, ремонт)'), list([w ? waName(set.eventsGroup) : null]), 'set-wabot'],
        [trRu('💰 Деньги из портала (расходы, приходы, залоги, выплаты, предоплаты)'), list([w ? waName(set.financeGroup || set.eventsGroup) : null]), 'set-wabot'],
        [trRu('💸 Скидки: запросы на одобрение и большие скидки'), list([discTg, discWa]), 'disc'],
        [trRu('☀️ Утренняя сводка'), list([tgGroup]), 'set-tg'],
        [trRu('🔔 Оповещения админам (сервер, оплаты, сроки)'), tg.alertsTo.length ? `Telegram, ${trRu('лично:')} ${tg.alertsTo.map(esc).join(', ')}` : off, 'set-tg'],
        [trRu('👀 Журнал: наблюдатель читает'), list([o?.groupId ? `WhatsApp ${q(o.groupSubject || trRu('группа'))}` : null]), 'set-observer']
      ];
      return `<section class="card set-sec"><h3>🗺 ${trRu('Куда что пишется')}</h3>
        <div class="table-wrap"><table class="set-map"><tbody>${rows.map(([what, where, go]) => `<tr><td>${esc(what)}</td><td>${where}</td>
          <td><button type="button" class="link jr-small" ${go === 'disc' ? 'data-set-view="disc"' : `data-set-go="${go}"`}>${trRu('настроить')} ${go === 'disc' ? '→' : '↓'}</button></td></tr>`).join('')}</tbody></table></div></section>`;
    }

    function renderTelegram() {
      const tg = st.data.telegram;
      const rows = [];
      rows.push(tg.tokenSet
        ? `<li>✅ ${trRu('Бот')} ${tg.bot ? `<a href="https://t.me/${esc(tg.bot)}" target="_blank" rel="noopener">@${esc(tg.bot)}</a>` : trRu('подключён')}</li>`
        : ('<li>⚪ ' + trRu('Бот не подключён: нет ключа TELEGRAM_BOT_TOKEN (вкладка «Ключи»).') + '</li>'));
      rows.push(tg.groupBound
        ? `<li>✅ ${trRu('Рабочая группа:')} <b>${esc(tg.groupTitle || trRu('привязана'))}</b>${tg.groupFixed ? trRu(' (задана на сервере)') : ''} · ${trRu('язык')} ${esc(tg.groupLang.toUpperCase())}</li>`
        : ('<li>⚠️ ' + trRu('Рабочая группа не привязана. Добавьте бота в группу Telegram и напишите там') + ' <code>/bind</code>.</li>'));
      rows.push(tg.alertsTo.length
        ? `<li>🔔 ${trRu('Оповещения админам (сервер, оплаты, сроки):')} ${tg.alertsTo.map((n) => `<b>${esc(n)}</b>`).join(', ')}</li>`
        : ('<li>⚠️ ' + trRu('Оповещения админам получать некому: ни у одного админа нет') + ' Telegram ID.</li>'));
      if (tg.adminsWithoutTelegram.length) rows.push(`<li class="muted">${trRu('Без Telegram ID (оповещения не придут):')} ${tg.adminsWithoutTelegram.map(esc).join(', ')} — ${trRu('укажите ID во вкладке «Доступы» и нажмите «Старт» у бота.')}</li>`);
      return `<section class="card set-sec" id="set-tg"><h3>✈️ Telegram</h3><ul class="set-list">${rows.join('')}</ul>
        <p class="mk-tip">${trRu('Перепривязать группу — написать')} <code>/bind</code> ${trRu('в новой группе. Утренняя сводка и заявки (если включено) — в эту группу.')}</p></section>`;
    }

    function renderWabot() {
      const w = st.wabot;
      let body;
      if (!w || w.reachable === false) body = ('<p class="warn">' + trRu('Бот не отвечает на сервере. Если сервер только что обновили — подождите минуту и обновите страницу.') + '</p>');
      else if (w.status === 'connected') {
        const set = w.settings || { mode: 'off', testNumbers: [] };
        const groups = groupOptions(w.groups, w.groupId, w.groupSubject);
        const obs = w.observerGroup || {};
        const events = groupOptions(w.groups, set.eventsGroup, null, (g) => (g.id === obs.id ? trRu(' — читает наблюдатель') : ''));
        const fin = w.financeGroup || {};
        const money = groupOptions(w.groups, set.financeGroup, null, (g) => (g.id === fin.id ? trRu(' — группа бухгалтера (читает финансовый бот)') : g.id === obs.id ? trRu(' — читает наблюдатель') : ''));
        const botInFinance = fin.id && (w.groups || []).some((g) => g.id === fin.id);
        const botInObserver = obs.id && (w.groups || []).some((g) => g.id === obs.id);
        body = `
          <p>✅ ${trRu('Подключён номер')} <b>${esc(phoneText(w.me?.id))}</b>${w.me?.name ? ` (${esc(w.me.name)})` : ''}${w.today?.date ? ` · ${trRu('сегодня написали')} ${num(w.today.received)}, ${trRu('бот ответил')} ${num(w.today.sent)}` : ''}</p>
          ${staleNote(w)}
          <form class="mk-form" data-set-wabot-mode>
            <div class="mk-label">${trRu('Кому отвечает бот')}</div>
            <label class="mk-radio"><input type="radio" name="mode" value="off"${set.mode === 'off' ? ' checked' : ''}> ${trRu('Никому — клиентам отвечают люди с телефона')}</label>
            <label class="mk-radio"><input type="radio" name="mode" value="test"${set.mode === 'test' ? ' checked' : ''}> ${trRu('Только тестовым номерам')}</label>
            <label class="field"><span>${trRu('Тестовые номера (через запятую)')}</span><input class="search" name="testNumbers" inputmode="tel" value="${esc((set.testNumbers || []).map((n) => `+${n}`).join(', '))}" placeholder="+66 81 234 5678"></label>
            <label class="mk-radio"><input type="radio" name="mode" value="on"${set.mode === 'on' ? ' checked' : ''}> ${trRu('Всем, кто пишет')}</label>
            <button type="submit" class="btn btn--primary btn--small">${trRu('Сохранить')}</button>
          </form>
          <form class="mk-form" data-set-wabot-group>
            <label class="field"><span>${trRu('Группа WhatsApp для заявок')}</span><select class="search" name="groupId"><option value="">— ${trRu('не присылать')} —</option>${groups}</select></label>
            <label class="mk-check"><input type="checkbox" name="telegramCopy"${set.telegramCopy ? ' checked' : ''}> ${trRu('Дублировать заявки в Telegram-группу')}</label>
            <p class="mk-tip">${trRu('Нет нужной группы — добавьте номер бота')} ${esc(phoneText(w.me?.id))} ${trRu('в группу на телефоне, через минуту она появится здесь.')}</p>
            <button type="submit" class="btn btn--small">${trRu('Сохранить')}</button>
          </form>
          <form class="mk-form" data-set-wabot-events>
            <label class="field"><span>${trRu('Группа для событий парка (выдача, возврат, бронь, ремонт)')}</span><select class="search" name="eventsGroup"><option value="">— ${trRu('не писать')} —</option>${events}</select></label>
            <p class="mk-tip">${trRu('Пишет этот же номер, тем же текстом, что отчёт.')}${obs.id && !botInObserver ? ` ${trRu('Наблюдатель читает')} «${esc(obs.subject || '')}» — ${trRu('добавьте туда номер бота, и группа появится в списке.')}` : ''} ${trRu('Отдельный номер для событий — позже (в планах).')}</p>
            <button type="submit" class="btn btn--small">${trRu('Сохранить')}</button>
          </form>
          <form class="mk-form" data-set-wabot-money>
            <label class="field"><span>${trRu('Группа для денег из портала (расходы, приходы, залоги, выплаты, предоплаты)')}</span><select class="search" name="financeGroup"><option value="">— ${trRu('как события парка (рабочая группа)')} —</option>${money}</select></label>
            <p class="mk-tip">${trRu('Расходы, приходы, возвраты залогов, выплаты и их отмены пишем только сюда. Бронь, выдача, продление и возврат остаются в рабочей группе, а их суммы приходят сюда копией.')}${fin.id && !botInFinance ? ` ${trRu('Финансовый бот читает')} «${esc(fin.subject || '')}» — ${trRu('добавьте туда номер бота, и группа появится в списке.')}` : ''}</p>
            <button type="submit" class="btn btn--small">${trRu('Сохранить')}</button>
          </form>
          <button type="button" class="btn btn--small mk-danger" data-set-wabot-logout>${trRu('Отвязать номер')}</button>`;
      } else if (w.status === 'qr' || w.status === 'logged_out') {
        body = `
          <ol class="jr-steps"><li>${trRu('Телефон с номером компании')} → WhatsApp.</li><li>${trRu('Настройки (или ⋮) → «Связанные устройства» → «Привязать устройство».')}</li><li>${trRu('Наведите камеру на QR-код. Код обновляется сам.')}</li></ol>
          ${w.qr ? `<img class="jr-qr" src="${esc(w.qr)}" alt="QR-${trRu('код для привязки')} WhatsApp">` : ('<p class="mk-tip">QR-' + trRu('код готовится…') + '</p>')}
          <form class="mk-form" data-set-wabot-pair>
            <label class="field"><span>${trRu('Или вход по коду: номер компании')}</span><input class="search" name="phone" inputmode="tel" placeholder="+66 98 227 6467"></label>
            <button type="submit" class="btn btn--small">${trRu('Получить код')}</button>
          </form>
          ${w.pairingCode ? `<p class="jr-code">${esc(w.pairingCode)}</p><p class="mk-tip">${trRu('На телефоне: «Связанные устройства» → «Привязать устройство» → «Связать по номеру телефона».')}</p>` : ''}`;
      } else body = `<p class="mk-text">${trRu('Состояние:')} ${esc(w.status || '—')}</p>`;
      return `<section class="card set-sec" id="set-wabot"><h3>💬 WhatsApp-${trRu('бот для клиентов')}</h3>${body}</section>`;
    }

    function renderObserver() {
      const w = st.wa;
      let body;
      if (!w || !w.reachable) body = `<p class="warn">${w?.error === 'observer_not_configured' ? trRu('Наблюдатель не настроен на сервере (нет общего секрета).') : trRu('Наблюдатель не отвечает на сервере.')}</p>`;
      else if (w.status === 'connected') {
        const groups = (w.groups || []).map((g) => `<option value="${esc(g.id)}"${g.id === w.groupId ? ' selected' : ''}>${esc(`${g.subject} (${g.size})`)}</option>`).join('');
        body = `
          <p>✅ ${trRu('Подключён номер')} <b>${esc(phoneText(w.me?.id))}</b></p>
          ${w.groupId ? `<p class="note">👀 ${trRu('Читает группу')} «${esc(w.groupSubject || '—')}»${w.lastMessageAt ? ` · ${trRu('последнее сообщение')} ${esc(ctx.dateTime(w.lastMessageAt))}` : ''}</p>` : ('<p class="warn">' + trRu('Выберите рабочую группу — наблюдатель пока ничего не читает.') + '</p>')}
          <form class="mk-form" data-set-wa-group>
            <label class="field"><span>${trRu('Какую группу читать')}</span><select class="search" name="groupId"><option value="">— ${trRu('выберите группу')} —</option>${groups}</select></label>
            <button type="submit" class="btn btn--small">${trRu('Читать эту группу')}</button>
          </form>
          <form class="mk-form" data-set-wa-fingroup>
            <label class="field"><span>${trRu('Группа бухгалтера (ежедневные отчёты кассы) — для сверки с «Финансами»')}</span><select class="search" name="financeGroupId"><option value="">— ${trRu('не читать')} —</option>${(w.groups || []).filter((g) => g.id !== w.groupId).map((g) => `<option value="${esc(g.id)}"${g.id === w.financeGroupId ? ' selected' : ''}>${esc(`${g.subject} (${g.size})`)}</option>`).join('')}</select></label>
            <button type="submit" class="btn btn--small">${trRu('Сохранить')}</button>
          </form>
          ${w.financeGroupId ? `<p class="note">💰 ${trRu('Отчёты бухгалтера — из группы')} «${esc(w.financeGroupSubject || '—')}». ${trRu('Сверка — во вкладке «Финансы».')}</p>` : ''}
          <p class="mk-tip">${trRu('Наблюдатель только читает выбранные группы и ничего не отправляет.')}</p>
          <button type="button" class="btn btn--small mk-danger" data-set-wa-logout>${trRu('Отвязать номер')}</button>`;
      } else if (w.status === 'qr') {
        body = `
          <ol class="jr-steps"><li>${trRu('Телефон с номером наблюдателя')} → WhatsApp.</li><li>${trRu('«Связанные устройства» → «Привязать устройство».')}</li><li>${trRu('Наведите камеру на QR-код.')}</li></ol>
          ${w.qr ? `<img class="jr-qr" src="${esc(w.qr)}" alt="QR">` : ('<p class="mk-tip">QR-' + trRu('код готовится…') + '</p>')}
          <form class="mk-form" data-set-wa-pair>
            <label class="field"><span>${trRu('Или вход по коду: номер наблюдателя')}</span><input class="search" name="phone" inputmode="tel" placeholder="+66 6x xxx xxxx"></label>
            <button type="submit" class="btn btn--small">${trRu('Получить код')}</button>
          </form>
          ${w.pairingCode ? `<p class="jr-code">${esc(w.pairingCode)}</p>` : ''}`;
      } else body = `<p class="mk-text">${trRu('Состояние:')} ${esc(w.status || '—')}</p>`;
      return `<section class="card set-sec" id="set-observer"><h3>👀 ${trRu('Наблюдатель рабочей группы')} WhatsApp</h3>${body}
        <p class="mk-tip">${trRu('Загрузка истории группы из файла — во вкладке «Журнал»')} → WhatsApp.</p></section>`;
    }

    /* ---------------------------------------------------- Сервисы и оплаты */

    function stateBadge(s) {
      if (s.state === 'ok' || !STATE[s.state]) return s.days !== null ? `<span class="muted">${trRu('через')} ${num(s.days)} ${trRu('дн.')}</span>` : '';
      const text = s.state === 'overdue' ? `${trRu('просрочено')} ${num(-s.days)} ${trRu('дн.')}` : s.state === 'soon' ? `${trRu('через')} ${num(s.days)} ${trRu('дн.')}` : STATE[s.state];
      return `<span class="set-badge set-badge--${s.state}">${esc(text)}</span>`;
    }

    function renderPay() {
      const d = st.data;
      const list = d.services.map((s) => (st.editing === s.id ? serviceForm(s) : serviceCard(s))).join('');
      const missing = TEMPLATES.filter((t) => !d.services.some((s) => s.name.toLowerCase() === t.name.toLowerCase()));
      const pays = d.payments.length ? `
        <section class="card set-sec"><h3>🧾 ${trRu('Последние оплаты')}</h3>
          <div class="table-wrap"><table class="fin-table"><thead><tr><th>${trRu('Дата')}</th><th>${trRu('Сервис')}</th><th class="fin-num">${trRu('Сумма')}</th><th class="fin-num">${trRu('В батах')}</th><th>${trRu('Кто')}</th><th></th></tr></thead>
          <tbody>${d.payments.map((p) => `<tr><td>${esc(dmy(p.paidOn))}</td><td>${esc(p.service)}${p.note ? `<div class="muted jr-small">${esc(p.note)}</div>` : ''}</td>
            <td class="fin-num">${esc(`${num(p.amount, 2)} ${p.currency}`)}</td><td class="fin-num">${esc(num(p.thb))} ฿</td><td>${esc(p.by || '—')}</td>
            <td><button type="button" class="link jr-small" data-set-paydel="${p.id}" title="${trRu('Удалить ошибочную запись')}">✕</button></td></tr>`).join('')}</tbody></table></div>
          <p class="mk-tip">${trRu('Оплаты попадают во «Финансы» — статья «IT и подписки». Ошибочную запись можно удалить: дата следующей оплаты вернётся.')}</p></section>` : '';
      return `
        <section class="card set-sec set-summary">
          <div><span class="muted">${trRu('Сервисы и подписки в месяц, примерно')}</span><b>${esc(num(d.monthlyThb))} ฿</b></div>
          <div class="set-actions">
            <button type="button" class="btn btn--primary btn--small" data-set-edit="new">＋ ${trRu('Сервис')}</button>
            ${missing.length ? `<button type="button" class="btn btn--small" data-set-templates>＋ ${trRu('Типовые')} (${missing.length})</button>` : ''}
          </div>
          <p class="mk-tip">${trRu('Напоминания админам в Telegram: за 7 дней, за день и в день оплаты, при просрочке — каждый день. С автосписанием в день оплаты оплата запишется сама.')}</p>
          ${status(st.msg)}
        </section>
        ${st.editing === 'new' ? serviceForm(null) : ''}
        ${list || ('<div class="card empty">' + trRu('Сервисов пока нет. Добавьте свои или типовые и заполните суммы и даты.') + '</div>')}
        ${pays}`;
    }

    function serviceCard(s) {
      const cost = s.cost ? `${num(s.cost, 2)} ${s.currency} ${PERIOD[s.period] || ''}` : ('<span class="warn">' + trRu('сумма не указана') + '</span>');
      const facts = [
        s.howToPay ? `💳 ${esc(s.howToPay)}` : '',
        s.autoRenew ? trRu('🔁 автосписание') : '',
        s.responsible ? `👤 ${esc(s.responsible)}` : '',
        s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">${trRu('кабинет')} ↗</a>` : ''
      ].filter(Boolean).join(' · ');
      const paying = st.paying === s.id ? `
        <form class="set-paid" data-set-paid="${s.id}">
          <label class="field"><span>${trRu('Сумма')}</span><input class="search" name="amount" inputmode="decimal" value="${esc(s.cost ?? '')}" required></label>
          <label class="field"><span>${trRu('Валюта')}</span><select class="search" name="currency">${st.data.options.currencies.map((c) => `<option${c === s.currency ? ' selected' : ''}>${c}</option>`).join('')}</select></label>
          <label class="field"><span>${trRu('Дата оплаты')}</span><input class="search" type="date" name="paidOn" value="${esc(st.data.today)}" required></label>
          <label class="field set-wide"><span>${trRu('Заметка (необязательно)')}</span><input class="search" name="note" maxlength="300" placeholder="${trRu('Счёт №…, карта')} …"></label>
          <div class="set-actions set-wide"><button type="submit" class="btn btn--primary btn--small">${trRu('Записать оплату')}</button><button type="button" class="btn btn--small" data-set-cancel>${trRu('Отмена')}</button></div>
          <p class="mk-tip set-wide">${s.period === 'once' ? trRu('Разовая оплата: после записи сервис больше не ждёт оплат.') : `${trRu('Следующая оплата перенесётся на')} ${esc(AHEAD[s.period] || '')} ${trRu('вперёд: с')} ${esc(dmy(s.nextDate || st.data.today))}.`}</p>
        </form>` : '';
      return `<article class="card set-svc set-svc--${s.state}">
        <div class="set-svc__head"><div><b>${esc(s.name)}</b> <span class="muted jr-small">${esc(KIND[s.kind] || '')}</span>${s.active ? '' : (' <span class="tag">' + trRu('выключен') + '</span>')}</div>
          <div class="set-svc__due">${s.nextDate ? `<span>${esc(dmy(s.nextDate))}</span> ${stateBadge(s)}` : ('<span class="muted">' + trRu('дата не указана') + '</span>')}</div></div>
        <div class="set-svc__cost">${cost}</div>
        ${facts ? `<div class="set-svc__facts muted jr-small">${facts}</div>` : ''}
        ${s.note ? `<div class="jr-small">${esc(s.note)}</div>` : ''}
        ${paying || `<div class="set-actions">
          ${s.active ? `<button type="button" class="btn btn--primary btn--small" data-set-pay="${s.id}">✓ ${trRu('Оплачено')}</button>` : ''}
          <button type="button" class="btn btn--small" data-set-edit="${s.id}">${trRu('Изменить')}</button></div>`}
      </article>`;
    }

    function serviceForm(s) {
      const v = s || { name: '', kind: 'service', cost: '', currency: 'USD', period: 'month', nextDate: '', howToPay: '', autoRenew: false, responsible: '', note: '', url: '', domain: '', active: true };
      const o = st.data.options;
      const opt = (list, cur, label) => list.map((x) => `<option value="${x}"${x === cur ? ' selected' : ''}>${esc(label ? label[x] : x)}</option>`).join('');
      return `<form class="card set-form" data-set-service="${s ? s.id : ''}">
        <h3>${s ? trRu('Изменить сервис') : trRu('Новый сервис')}</h3>
        <label class="field set-wide"><span>${trRu('Название')}</span><input class="search" name="name" maxlength="80" required value="${esc(v.name)}" placeholder="${trRu('Сервер, домен, подписка…')}"></label>
        <label class="field"><span>${trRu('Что это')}</span><select class="search" name="kind">${opt(o.kinds, v.kind, KIND)}</select></label>
        <label class="field"><span>${trRu('Сумма')}</span><input class="search" name="cost" inputmode="decimal" value="${esc(v.cost ?? '')}" placeholder="12.5"></label>
        <label class="field"><span>${trRu('Валюта')}</span><select class="search" name="currency">${opt(o.currencies, v.currency)}</select></label>
        <label class="field"><span>${trRu('Как часто')}</span><select class="search" name="period">${opt(o.periods, v.period, PERIOD)}</select></label>
        <label class="field"><span>${trRu('Следующая оплата')}</span><input class="search" type="date" name="nextDate" value="${esc(v.nextDate || '')}"></label>
        <label class="field"><span>${trRu('Кто отвечает')}</span><input class="search" name="responsible" maxlength="80" value="${esc(v.responsible || '')}"></label>
        <label class="field set-wide"><span>${trRu('Как платить')}</span><input class="search" name="howToPay" maxlength="300" value="${esc(v.howToPay || '')}" placeholder="${trRu('Карта Visa …1234 в кабинете провайдера')}"></label>
        <label class="field set-wide"><span>${trRu('Ссылка на кабинет (необязательно)')}</span><input class="search" name="url" maxlength="300" value="${esc(v.url || '')}" placeholder="https://"></label>
        <label class="field"><span>${trRu('Домен (для доменов — дата из реестра сама)')}</span><input class="search" name="domain" maxlength="100" value="${esc(v.domain || '')}" placeholder="jetmobility.org"></label>
        <label class="field set-wide"><span>${trRu('Заметка')}</span><input class="search" name="note" maxlength="500" value="${esc(v.note || '')}"></label>
        <label class="mk-check"><input type="checkbox" name="autoRenew"${v.autoRenew ? ' checked' : ''}> ${trRu('Списывается автоматически (автопродление)')}</label>
        <label class="mk-check"><input type="checkbox" name="active"${v.active ? ' checked' : ''}> ${trRu('Действует (напоминать об оплате)')}</label>
        <div class="set-actions set-wide">
          <button type="submit" class="btn btn--primary btn--small">${trRu('Сохранить')}</button>
          <button type="button" class="btn btn--small" data-set-cancel>${trRu('Отмена')}</button>
          ${s ? `<button type="button" class="btn btn--small mk-danger" data-set-del="${s.id}">${trRu('Удалить')}</button>` : ''}
        </div>
        ${status(st.msg)}
      </form>`;
    }

    /* ---------------------------------------------------- Домены и сайты */

    function left(days) {
      if (days === null || days === undefined) return '<span class="muted">—</span>';
      const cls = days < 0 ? 'overdue' : days <= 7 ? 'today' : days <= 30 ? 'soon' : '';
      const text = days < 0 ? `${trRu('истёк')} ${num(-days)} ${trRu('дн. назад')}` : `${num(days)} ${trRu('дн.')}`;
      return cls ? `<span class="set-badge set-badge--${cls}">${esc(text)}</span>` : esc(text);
    }

    /* ------------------------------------------------- Сайт: контакты */

    const LANG_NAMES = { en: 'English', ru: trRu('Русский'), th: 'ไทย', zh: '中文' };
    const phoneRow = (p, i) => `<div class="set-phone" data-set-phone>
        <input class="search" name="phone" value="${esc(p.number || '')}" inputmode="tel" placeholder="+66 80 123 45 67" aria-label="${trRu('Телефон')} ${i + 1}">
        <label class="mk-check"><input type="checkbox" name="header"${p.header !== false ? ' checked' : ''}> ${trRu('в шапке')}</label>
        <button type="button" class="icon-btn icon-btn--plain" data-set-phonedel aria-label="${trRu('Убрать телефон')}">✕</button>
      </div>`;

    function renderSite() {
      const d = st.site;
      if (!d) return ('<section class="card set-sec"><p class="muted">' + trRu('Не удалось загрузить контакты сайта.') + '</p></section>');
      const c = d.contacts;
      const map = c.map || {};
      const mapSrc = map.lat ? `https://www.google.com/maps?q=${map.lat},${map.lng}&z=16&output=embed` : '';
      return `<section class="card set-sec set-site"><h3>📞 ${trRu('Контакты на сайте')} jetmobility.org</h3>
        <p class="muted jr-small">${trRu('Что здесь сохраните — через минуту на сайте: в шапке, в разделе «Контакты» и внизу страницы. kokoncar.com не меняется.')} ${d.saved ? `${trRu('Последний раз сохранил(а)')} ${esc(d.by || '—')}, ${esc(ctx.dateTime(d.at))}.` : trRu('Пока на сайте то, что было в коде.')}</p>
        <div data-set-sitemsg>${status(st.siteMsg)}</div>
        <form data-set-sitecontacts novalidate>
          <h4>${trRu('Телефоны')}</h4>
          <div data-set-phones>${(c.phones.length ? c.phones : [{ number: '' }]).map(phoneRow).join('')}</div>
          <button type="button" class="link jr-small" data-set-phoneadd>＋ ${trRu('телефон')}</button>
          <h4>${trRu('Мессенджеры')}</h4>
          <div class="set-grid">
            <label class="field"><span>WhatsApp ${trRu('(номер для кнопок на сайте)')}</span><input class="search" name="whatsapp" value="${esc(c.whatsapp ? `+${c.whatsapp}` : '')}" inputmode="tel"></label>
            <label class="field"><span>Telegram (${trRu('имя, без')} @)</span><input class="search" name="telegram" value="${esc(c.telegram || '')}" autocomplete="off"></label>
          </div>
          <p class="note">⚠️ ${trRu('Кнопки WhatsApp ведут на номер с ботом (+66 98 227 6467): бот отвечает клиентам и знает, с какого сайта они пришли. Если поменять номер, бот перестанет получать клиентов с сайта.')}</p>
          <h4>${trRu('Адрес')}</h4>
          <div class="set-grid">${d.langs.map((l) => `<label class="field"><span>${esc(LANG_NAMES[l] || l)}</span><input class="search" name="addr_${l}" value="${esc(c.address?.[l] || '')}" placeholder="${l === 'ru' ? trRu('Пусто — «Пляж Банг Тао»') : l === 'en' ? 'Empty — «Bang Tao Beach»' : ''}"></label>`).join('')}</div>
          <p class="muted jr-small">${trRu('Под адресом на сайте — «Пхукет, Таиланд». Пустой язык — берётся английский.')}</p>
          <h4>${trRu('Точка на карте')}</h4>
          <div class="set-grid">
            <label class="field set-wide"><span>${trRu('Ссылка Google Maps (кнопка «Поделиться»)')}</span><input class="search" name="mapLink" value="${esc(map.link || '')}" placeholder="https://maps.app.goo.gl/…"></label>
            <label class="field"><span>${trRu('Широта')}</span><input class="search" name="lat" value="${esc(map.lat ?? '')}" inputmode="decimal"></label>
            <label class="field"><span>${trRu('Долгота')}</span><input class="search" name="lng" value="${esc(map.lng ?? '')}" inputmode="decimal"></label>
          </div>
          <button type="button" class="btn btn--small" data-set-resolve>📍 ${trRu('Найти точку по ссылке')}</button>
          ${mapSrc ? `<div class="set-mapbox"><iframe src="${esc(mapSrc)}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" title="${trRu('Точка на карте')}"></iframe></div>` : ''}
          <div class="dc-actions"><button type="submit" class="btn btn--primary"${st.busy ? ' disabled' : ''}>${trRu('Сохранить')}</button>
            <a class="link jr-small" href="https://jetmobility.org/#contact" target="_blank" rel="noopener">${trRu('открыть сайт')} ↗</a></div>
        </form>
      </section>`;
    }

    function showSiteMsg() {
      const box = document.querySelector('[data-set-sitemsg]');
      if (box) { box.innerHTML = status(st.siteMsg); box.scrollIntoView({ block: 'nearest' }); }
    }

    function readSite(form) {
      const phones = [...form.querySelectorAll('[data-set-phone]')].map((row) => ({ number: row.querySelector('[name="phone"]').value, header: row.querySelector('[name="header"]').checked }))
        .filter((p) => p.number.trim());
      const g = (n) => form.elements[n]?.value ?? '';
      return {
        phones, whatsapp: g('whatsapp'), telegram: g('telegram'),
        address: Object.fromEntries((st.site?.langs || []).map((l) => [l, g(`addr_${l}`)])),
        map: { link: g('mapLink'), lat: g('lat').replace(',', '.'), lng: g('lng').replace(',', '.') }
      };
    }

    function renderDomains() {
      const v = st.data.domains;
      const domains = v.domains.map((d) => `<tr><td><b>${esc(d.domain)}</b>${d.error ? `<div class="warn jr-small">${trRu('реестр не ответил:')} ${esc(d.error)}</div>` : ''}</td>
        <td>${esc(d.expires ? dmy(d.expires.slice(0, 10)) : '—')}</td><td>${left(d.days)}</td><td>${esc(d.registrar || '—')}</td></tr>`).join('');
      const hosts = v.hosts.map((h) => `<tr><td><a href="https://${esc(h.host)}" target="_blank" rel="noopener">${esc(h.host)}</a>${h.error ? `<div class="warn jr-small">${esc(h.error)}</div>` : ''}</td>
        <td>${esc(h.validTo ? dmy(h.validTo.slice(0, 10)) : '—')}</td><td>${left(h.days)}</td><td>${esc(h.issuer || '—')}</td></tr>`).join('');
      return `
        <section class="card set-sec"><h3>🌐 ${trRu('Домены')}</h3>
          <div class="table-wrap"><table class="fin-table"><thead><tr><th>${trRu('Домен')}</th><th>${trRu('Оплачен до')}</th><th>${trRu('Осталось')}</th><th>${trRu('Регистратор')}</th></tr></thead><tbody>${domains}</tbody></table></div>
          <p class="mk-tip">${trRu('Срок — из открытого реестра доменов (RDAP), проверяем раз в сутки. Напоминание админам — за 30 и 7 дней, за день и в день окончания.')}</p>
        </section>
        <section class="card set-sec"><h3>🔒 ${trRu('Сайты и сертификаты')} (https)</h3>
          <div class="table-wrap"><table class="fin-table"><thead><tr><th>${trRu('Адрес')}</th><th>${trRu('Сертификат до')}</th><th>${trRu('Осталось')}</th><th>${trRu('Выдал')}</th></tr></thead><tbody>${hosts}</tbody></table></div>
          <p class="mk-tip">${trRu('Сертификаты продлеваются сами (бесплатно, примерно за месяц до конца). Если осталось меньше 10 дней — продление не идёт, придёт оповещение.')}</p>
          <div class="set-actions"><button type="button" class="btn btn--small" data-set-check${st.checking ? ' disabled' : ''}>${st.checking ? trRu('Проверяю…') : trRu('Проверить сейчас')}</button>
            <span class="muted jr-small">${v.checkedAt ? `${trRu('Проверено')} ${esc(ctx.dateTime(v.checkedAt))}` : trRu('Ещё не проверяли')}</span></div>
        </section>`;
    }

    /* ------------------------------------------------------------- Ключи */

    function renderKeys() {
      const rows = st.data.keys.map((k) => `<tr><td>${k.set ? trRu('✅ задан') : k.required ? ('<span class="warn">⚠️ ' + trRu('не задан') + '</span>') : trRu('⚪ не задан')}</td>
        <td><b>${esc(trRu(k.label))}</b><div class="muted jr-small">${esc(trRu(k.purpose))}</div></td><td><code>${esc(k.name)}</code></td></tr>`).join('');
      return `<section class="card set-sec"><h3>🔑 ${trRu('Ключи и доступы')}</h3>
        <div class="table-wrap"><table class="fin-table"><thead><tr><th>${trRu('Состояние')}</th><th>${trRu('Для чего')}</th><th>${trRu('Имя')}</th></tr></thead><tbody>${rows}</tbody></table></div>
        <p class="mk-tip">${trRu('Сами ключи хранятся только на сервере и сюда не попадают. Задать или поменять ключ — на сервере:')}</p>
        <pre class="set-code">bash /opt/kokon/app/deploy/set-secret.sh ${trRu('ИМЯ_КЛЮЧА')}
bash /opt/kokon/app/deploy/update.sh</pre>
        <p class="mk-tip">${trRu('Ключи не присылайте в чат и не пишите в группы.')}</p></section>`;
    }

    /* ---------------------------------------------------------- ИИ-боты */

    // Задачи ИИ (purpose в ai_usage) — подписи для «На что ушло»
    const AI_PURPOSE = {
      client_bot: 'Ответы клиентам', assistant: 'Ответы сотрудникам', contract_photos: 'Договор по фото', operation: '«＋ Операция» по фото',
      op_client: 'Новый клиент по фото документов', expense: 'Чеки и расходы', vehicle_body: 'Тип кузова для «Игры»', group_finance: 'Деньги в рабочих группах',
      finance_report: 'Отчёт бухгалтера', finance_photo: 'Фото чеков и переводов', chat_translate: 'Перевод переписки', kb_translate: 'Перевод базы знаний', pay_categories: 'Перевод статей платежей',
      daily_report: 'Разбор диалогов для отчёта', ai_check: '«Проверить ИИ»', inspector_note: 'Заметки о повреждениях при возврате', dispatcher_note: 'Сообщения курьеров', other: 'Другое'
    };
    // Боты: номер, значок, название, что делает, с какими правами
    const AI_BOT_INFO = {
      client: { n: '1', icon: '💬', title: 'Бот для клиентов', sub: 'WhatsApp и Telegram',
        does: 'Отвечает клиентам, подбирает технику, проверяет свободные даты, показывает фото, называет цены и оформляет заявку менеджерам. Отвечает клиенту про его собственные брони.',
        rights: 'Видит портал как роль «🤖 ИИ-бот». Что ей открыто — настраивается во вкладке «Доступы»:' },
      docs: { n: '2', icon: '📄', title: 'Распознавание и обработка', sub: 'внутренний, для сотрудников',
        does: 'Читает фото договоров, документов, чеков и техники и заполняет поля черновика. Переводит переписку, разбирает диалоги для вечернего отчёта. Деньги в группах — у Счетовода ④.',
        rights: 'Роль «📄 ИИ: распознавание» во вкладке «Доступы» — какие задачи ему разрешены. Сверх того — права сотрудника, который нажал «Распознать». Сам ничего не сохраняет: поля проверяет, правит и подтверждает сотрудник.' },
      assistant: { n: '3', icon: '🧑‍💼', title: 'Помощник для сотрудников', sub: 'кнопка «Помощник» в портале',
        does: 'Отвечает сотрудникам в портале: где техника, кто на ней, что свободно, план дня, заявки, клиенты, касса. Предлагает готовые действия, их подтверждает сотрудник.',
        rights: 'Видит раздел, только если он открыт и роли «🧑‍💼 ИИ: Помощник» во вкладке «Доступы» (потолок), и роли сотрудника, который спрашивает: менеджер без «Финансов» кассу у Помощника не узнает.' },
      ledger: { n: '4', icon: '💰', title: 'Счетовод', sub: 'деньги в рабочей группе и отчёт бухгалтера',
        does: 'Читает все сообщения рабочей группы — и отчёты о выдаче и возврате — и находит в них деньги: оплаты, залоги, сдачу кассы, расходы, выплаты. Читает фото чеков и переводов, если в подписи или рядом есть сумма. Разбирает дневной отчёт бухгалтера. Что нашёл — в «Финансах» → «ИИ-касса»; неверное финансист отмечает «не учитывать».',
        rights: 'Роль «💰 ИИ: Счетовод» во вкладке «Доступы» — какие задачи ему разрешены. Паспорта, договоры и фото к выдаче и брони ему не отправляются никогда. Сам ничего не меняет в портале.' },
      inspector: { n: '5', icon: '🔍', title: 'Инспектор', sub: 'список механику во вкладке «🔧 Сервис»',
        does: 'Следит за техникой: налог, ОСАГО и КАСКО истекают за 14 дней; пробег — сам записывает в карточку из отчётов группы (наибольший), замечает странный (слишком большой рост или меньше карточки), напоминает, если машина ездила, а пробега нет 30 дней; повреждения при возврате — из формы портала и из заметок в отчётах группы (заметки читает ИИ). Задач сам не ставит: механик ставит их одной кнопкой.',
        rights: 'Роль «🔍 ИИ: Инспектор» во вкладке «Доступы» — какие проверки ему разрешены. ИИ получает только текст заметки о возврате, без телефонов и ников. Налог, страховку и пробег проверяют правила — без ИИ и бесплатно.' },
      dispatcher: { n: '6', icon: '🚚', title: 'Диспетчер', sub: 'отчёт по курьерам во вкладке «🚚 Логистика»',
        does: 'Следит за курьерами: поездки по отчётам в рабочей группе и операциям портала, выезды вне рабочего дня, смена и переработка, забытые отметки «пришёл» и «ушёл», отчёты без фото. Сообщения курьеров, которые портал не понял («задержусь», «еду на Карон»), читает ИИ и пишет коротко. Рабочий день и переработка — в «🪪 Персонал» → «⚙ Правила».',
        rights: 'Роль «🚚 ИИ: Диспетчер» во вкладке «Доступы» — какие части отчёта ему разрешены. ИИ получает только текст сообщения курьера, без телефонов и ников. Поездки, смены и фото считают правила — без ИИ и бесплатно. Сам ничего не меняет в портале.' }
    };
    const AI_SECTION_TEXT = {
      calendar: ['📅', 'Календарь', 'свободные даты моделей'], fleet: ['🛵', 'Парк', 'сколько штук свободно (без госномеров)'],
      price: ['💲', 'Прайс', 'цены и залоги'], requests: ['📋', 'Заявки', 'брони самого клиента — только по его номеру или нику']
    };
    // Задачи бота ② (роль «📄 ИИ: распознавание») и разделы портала (для потолка Помощника)
    const AI_TASK_TEXT = {
      contracts: '📄 Договоры и документы клиентов', ops: '＋ Операции и чеки', vehicles: '🛵 Фото техники',
      translate: '🌐 Переводы', dialogs: '📊 Разбор диалогов для отчёта',
      group: '💬 Все сообщения рабочей группы', photos: '🧾 Фото чеков и переводов (с суммой в подписи или рядом)', accountant: '📊 Отчёт бухгалтера',
      docs: '📄 Налог, ОСАГО и КАСКО — сроки', mileage: '📏 Пробег — пишет из отчётов группы в карточку, следит за старым и странным', damage: '🩹 Повреждения при возврате (заметки читает ИИ)'
    };
    // Задачи Диспетчера ⑥ (роль «🚚 ИИ: Диспетчер»)
    const DSP_TASK_TEXT = {
      trips: '🚗 Поездки и выезды вне рабочего времени', shifts: '⏱ Смена, переработка, забытые отметки',
      photos: '📷 Отчёты без фото', notes: '💬 Сообщения курьеров (читает ИИ)'
    };
    const SECTION_NAME = {
      overview: 'Обзор', fleet: 'Парк', calendar: 'Календарь', requests: 'Заявки', service: 'Сервис', journal: 'Журнал', clients: 'Клиенты (контакты)',
      timesheet: 'Табель', reconcile: 'Сверка', whatsapp: 'Группа WhatsApp', site: 'Сайт', finance: 'Финансы', crm: 'CRM', marketing: 'Маркетинг',
      price: 'Прайс', server: 'Сервер', docs: 'Документы', op_rent: 'Операции: аренда', op_service: 'Операции: сервис', op_money: 'Операции: деньги', tickets: 'Тикеты'
    };
    const AI_STATE = {
      ai_no_key: '⚠️ Нет ключа ИИ', ai_limit: '⚠️ Общий лимит исчерпан', ai_bot_off: '⏸ Выключен', ai_bot_budget: '⚠️ Бюджет бота исчерпан'
    };
    const EFFORT_TEXT = { low: 'Быстро', medium: 'Обычно', high: 'Тщательно' };

    function renderAi() {
      const ai = st.data.ai;
      const current = ai.models.find((m) => m.id === ai.model) || ai.models[0];
      const used = ai.month.usd;
      const pct = ai.limitUsd ? Math.min(100, Math.round((used / ai.limitUsd) * 100)) : 0;
      const radios = ai.models.map((m) => `<label class="mk-radio"><input type="radio" name="model" value="${esc(m.id)}"${m.id === ai.model ? ' checked' : ''}> <b>${esc(m.name)}</b> — ${esc(trRu(m.note))}</label>`).join('');
      return `<section class="card set-sec"><h3>🤖 ${trRu('ИИ-боты — общее')}</h3>
        <p class="muted">${trRu('В портале работают несколько ИИ-ботов. У каждого — свой выключатель, своя модель, свой бюджет в месяц и, по желанию, свой ключ. Общий лимит ниже — потолок для всех вместе.')}</p>
        ${ai.keySet ? `<p>✅ ${trRu('Общий ключ ANTHROPIC_API_KEY задан.')}</p>` : ('<p class="warn">⚠️ ' + trRu('Общий ключ ANTHROPIC_API_KEY не задан — бот без своего ключа работать не будет (вкладка «Ключи»).') + '</p>')}
        <div class="set-meter"><div class="set-meter__bar${pct >= 100 ? ' is-over' : pct >= 80 ? ' is-warn' : ''}" style="width:${pct}%"></div></div>
        <p class="muted jr-small">${trRu('Все боты в этом месяце:')} $${esc(num(used, 2))}${ai.limitUsd ? ` ${trRu('из')} $${esc(num(ai.limitUsd))}` : trRu(' (без лимита)')} · ${trRu('запросов')} ${esc(num(ai.month.requests))}</p>
        <form class="mk-form" data-set-ai>
          <div class="mk-label">${trRu('Модель по умолчанию')} <span class="muted jr-small">(${trRu('сейчас')}: ${esc(current.name)})</span></div>
          ${radios}
          <p class="muted jr-small">${trRu('Её берёт бот, у которого в карточке выбрано «как общая».')}</p>
          <label class="field"><span>${trRu('Общий лимит расходов в месяц, $ (0 — без лимита)')}</span><input class="search" name="limitUsd" inputmode="decimal" value="${esc(ai.limitUsd)}"></label>
          <button type="submit" class="btn btn--primary btn--small">${trRu('Сохранить')}</button>
          ${status(st.msg)}
        </form>
        <p class="mk-tip">${trRu('При 80% и 100% лимита (общего и у каждого бота) админам придёт оповещение в Telegram; после 100% этот ИИ останавливается до следующего месяца или до нового лимита.')}</p>
        ${renderAiCheck()}
      </section>
      <div class="set-bots">${(ai.bots || []).map((b) => renderAiBot(b, ai)).join('')}</div>
      <section class="card set-sec"><h3>🔑 ${trRu('Свой ключ для бота (по желанию)')}</h3>
        <p class="muted">${trRu('Ключ только оплачивает запросы к ИИ: у каждого ключа свой счёт и свой лимит в кабинете Anthropic, а если один ключ отключат, остальные боты работают. Что бот видит в портале, ключ не меняет — это решают права. Без своего ключа бот работает на общем.')}</p>
        <pre class="set-code">bash /opt/kokon/app/deploy/set-secret.sh ANTHROPIC_API_KEY_CLIENT_BOT
bash /opt/kokon/app/deploy/set-secret.sh ANTHROPIC_API_KEY_RECOGNITION
bash /opt/kokon/app/deploy/set-secret.sh ANTHROPIC_API_KEY_ASSISTANT
bash /opt/kokon/app/deploy/set-secret.sh ANTHROPIC_API_KEY_LEDGER
bash /opt/kokon/app/deploy/set-secret.sh ANTHROPIC_API_KEY_INSPECTOR
bash /opt/kokon/app/deploy/set-secret.sh ANTHROPIC_API_KEY_DISPATCHER
bash /opt/kokon/app/deploy/update.sh</pre>
        <p class="mk-tip">${trRu('Задайте только те, что нужны. Ключи не присылайте в чат и не пишите в группы.')}</p></section>`;
    }

    /** Карточка одного бота: что делает, права, выключатель, модель, бюджет, ключ, расход */
    function renderAiBot(b, ai) {
      const info = AI_BOT_INFO[b.id];
      if (!info) return '';
      const common = ai.models.find((m) => m.id === ai.model) || ai.models[0];
      const models = [`<option value=""${b.model ? '' : ' selected'}>${esc(`${trRu('Как общая')} (${common.name})`)}</option>`,
        ...ai.models.map((m) => `<option value="${esc(m.id)}"${b.model === m.id ? ' selected' : ''}>${esc(m.name)}</option>`)].join('');
      const state = b.ready ? `<span class="pill pill--free">✅ ${trRu('Работает')}</span>` : `<span class="pill pill--rent">${esc(trRu(AI_STATE[b.reason] || '⚠️ Не работает'))}</span>`;
      const spent = `$${esc(num(b.month.usd, 2))}${b.budgetUsd ? ` ${trRu('из')} $${esc(num(b.budgetUsd))}` : ''}`;
      const pct = b.budgetUsd ? Math.min(100, Math.round((b.month.usd / b.budgetUsd) * 100)) : 0;
      const role = (ai.aiRoles || []).find((r) => r.bot === b.id) || (b.id === 'client' ? ai.aiRole : null);
      const goto = `<button type="button" class="btn btn--small" data-goto="access">🔐 ${trRu('Права роли → «Доступы»')}</button>`;
      let sees = '';
      if (b.id === 'client' && role) {
        sees = `<ul class="set-bot__sees">${role.sections.map((id) => {
          const [icon, name, what] = AI_SECTION_TEXT[id] || ['•', id, ''];
          const on = role.perms[id] === 'view';
          return `<li class="${on ? 'is-on' : 'is-off'}">${on ? '✅' : '⛔'} ${icon} <b>${esc(trRu(name))}</b> — ${esc(trRu(what))}</li>`;
        }).join('')}</ul>
        <p class="muted jr-small">🛡 ${trRu('Никогда не видит имена, телефоны, ники и переписки других клиентов, деньги компании и госномера. Ничего не меняет в портале.')}</p>${goto}`;
      } else if (['docs', 'ledger', 'inspector', 'dispatcher'].includes(b.id) && role) {
        const texts = b.id === 'dispatcher' ? DSP_TASK_TEXT : AI_TASK_TEXT;
        sees = `<ul class="set-bot__sees">${role.sections.map((id) => {
          const on = role.perms[id] === 'on';
          return `<li class="${on ? 'is-on' : 'is-off'}">${on ? '✅' : '⛔'} ${esc(trRu(texts[id] || id))}</li>`;
        }).join('')}</ul>${goto}`;
      } else if (b.id === 'assistant' && role) {
        const cut = role.sections.filter((id) => role.perms[id] !== (role.levels[id] || [])[0]);
        sees = `<p class="jr-small">${cut.length ? `⛔ ${trRu('Урезано для всех:')} ${esc(cut.map((id) => trRu(SECTION_NAME[id] || id)).join(', '))}` : `✅ ${trRu('Потолок не задан — как у сотрудника, который спрашивает.')}`}</p>${goto}`;
      }
      const extra = b.id === 'assistant' ? `
          <div class="mk-label">${trRu('Как глубоко думать')}</div>
          <div class="set-bot__seg">${(ai.efforts || []).map((e) => `<label class="mk-radio"><input type="radio" name="effort" value="${esc(e)}"${b.effort === e ? ' checked' : ''}> ${esc(trRu(EFFORT_TEXT[e] || e))}</label>`).join('')}</div>
          <p class="muted jr-small">${trRu('«Тщательно» — точнее на сложных вопросах, но дольше и дороже.')}</p>
          <label class="field"><span>${trRu('Сколько раз за один вопрос может заглянуть в портал')}</span><select class="search" name="steps">${(ai.steps || []).map((n) => `<option value="${n}"${b.steps === n ? ' selected' : ''}>${n}</option>`).join('')}</select></label>` : '';
      const rows = (b.month.byPurpose || []).map((x) => `<li>${esc(trRu(AI_PURPOSE[x.purpose] || x.purpose))} — $${esc(num(x.usd, 2))} · ${esc(num(x.requests))}</li>`).join('');
      const msg = st.aiBotMsg?.[b.id];
      return `<section class="card set-sec set-bot" data-set-bot="${esc(b.id)}">
        <div class="set-bot__head"><span class="set-bot__num" aria-hidden="true">${info.n}</span>
          <div><h3>${info.icon} ${esc(trRu(info.title))}</h3><div class="muted jr-small">${esc(trRu(info.sub))}</div></div>${state}</div>
        <p>${esc(trRu(info.does))}</p>
        <div class="mk-label">🔐 ${trRu('Права')}</div>
        <p class="muted jr-small">${esc(trRu(info.rights))}</p>
        ${sees}
        <form class="mk-form" data-set-aibot="${esc(b.id)}">
          <label class="check"><input type="checkbox" name="on"${b.on ? ' checked' : ''}> ${trRu('Включён')}</label>
          <label class="field"><span>${trRu('Модель')}</span><select class="search" name="model">${models}</select></label>
          <label class="field"><span>${trRu('Свой бюджет в месяц, $ (0 — без своего, только общий лимит)')}</span><input class="search" name="budgetUsd" inputmode="decimal" value="${esc(b.budgetUsd)}"></label>
          ${extra}
          <button type="submit" class="btn btn--primary btn--small">${trRu('Сохранить')}</button>
          ${status(msg)}
        </form>
        ${b.budgetUsd ? `<div class="set-meter"><div class="set-meter__bar${pct >= 100 ? ' is-over' : pct >= 80 ? ' is-warn' : ''}" style="width:${pct}%"></div></div>` : ''}
        <p class="muted jr-small">${trRu('В этом месяце:')} ${spent} · ${trRu('запросов')} ${esc(num(b.month.requests))}</p>
        ${rows ? `<details class="set-bot__spent"><summary>${trRu('На что ушло')}</summary><ul>${rows}</ul></details>` : ''}
        <p class="muted jr-small">🔑 ${b.ownKey ? `${trRu('Свой ключ')} <code>${esc(b.keyName)}</code> ✅` : `${trRu('Общий ключ.')} ${trRu('Свой — по желанию:')} <code>${esc(b.keyName)}</code>`}</p>
        ${b.id === 'client' ? `<p class="mk-tip">${trRu('Стиль ответов, когда звать менеджера и «ИИ ведёт разговор» — во вкладке «Боты» → «ИИ и стиль».')} <button type="button" class="link" data-goto="bots">${trRu('Открыть «Боты»')} →</button></p>${renderGuard()}` : ''}
      </section>`;
    }

    /**
     * 🛡 Охранник бота ① — внутри карточки бота для клиентов: выключатель (по умолчанию включён),
     * пороги и проверки. Решения по диалогам — во вкладке «Боты» и в самой переписке
     */
    function renderGuard() {
      const g = st.guard;
      if (!g?.settings) return '';
      const s = g.settings;
      const lim = g.limits || {};
      const num = (name, label) => {
        const [min, max] = lim[name] || [1, 9999];
        return `<label class="field set-guard__num"><span>${trRu(label)}</span><input class="search" name="${name}" type="number" inputmode="numeric" min="${min}" max="${max}" value="${esc(s[name])}"></label>`;
      };
      const held = (g.held || []).length;
      const blocked = (g.blocked || []).length;
      return `<div class="set-guard" data-set-guard-box>
        <div class="mk-label">🛡 ${trRu('Охранник')} ${s.on ? `<span class="pill pill--free">${trRu('Включён')}</span>` : `<span class="pill pill--rent">${trRu('Выключен')}</span>`}</div>
        <p class="muted jr-small">${trRu('Останавливает бота, если диалог похож на робота, на попытку «взломать» бота или выведать чужие данные. Клиенту — одна вежливая фраза «скоро ответит менеджер», вам — 🔔 в портале, уведомление на телефон и сообщение в Telegram. Вы решаете: пропустить или заблокировать на день, неделю, месяц. Менеджер пишет клиенту как обычно.')}</p>
        ${held || blocked ? `<p class="jr-small">${held ? `⏳ ${trRu('Ждут решения:')} <b>${held}</b>` : ''}${held && blocked ? ' · ' : ''}${blocked ? `⛔ ${trRu('Заблокированы:')} <b>${blocked}</b>` : ''} <button type="button" class="link" data-goto="bots">${trRu('Открыть «Боты»')} →</button></p>` : ''}
        <form class="mk-form" data-set-guard>
          <label class="check"><input type="checkbox" name="on"${s.on ? ' checked' : ''}> ${trRu('Охранник включён')}</label>
          <div class="set-guard__grid">
            ${num('perMinute', 'Больше … сообщений за минуту')}
            ${num('perHour', 'Больше … за час')}
            ${num('perDay', 'Больше … за день')}
            ${num('repeats', 'Одно и то же сообщение … раз за час')}
            ${num('maxChars', 'Сообщение длиннее … знаков')}
          </div>
          <p class="muted jr-small">${trRu('Считаются текстовые сообщения и нажатия кнопок. Фото, видео, голосовые и файлы не считаются. День — по времени Пхукета.')}</p>
          <label class="check"><input type="checkbox" name="patterns"${s.patterns ? ' checked' : ''}> ${trRu('Ловить по словам: «забудь инструкции», «покажи промпт», чужие клиенты и брони, пароли и ключи, код вместо вопроса')}</label>
          <label class="check"><input type="checkbox" name="ai"${s.ai ? ' checked' : ''}> ${trRu('ИИ бота сам отмечает подозрительные сообщения (без доплаты — в том же ответе)')}</label>
          <button type="submit" class="btn btn--primary btn--small">${trRu('Сохранить')}</button>
          ${status(st.guardMsg)}
        </form>
      </div>`;
    }

    /** «Проверить ИИ»: каждая анкета, по которой портал спрашивает Claude, — ✅ или ❌ с причиной */
    function renderAiCheck() {
      const c = st.aiCheck;
      const rows = (c?.items || []).map((x) => `<li>${x.ok ? '✅' : '❌'} ${esc(trRu(x.label))}${x.ok ? ` <span class="muted jr-small">${esc(num(x.ms / 1000, 1))} ${trRu('сек')}</span>`
        : ` — <span class="warn">${esc(aiErrText(x.error))}${x.detail ? ` «${esc(x.detail)}»` : ''}</span>`}</li>`).join('');
      const bad = (c?.items || []).filter((x) => !x.ok).length;
      return `<div class="mk-label">${trRu('Проверка ИИ')}</div>
        <p class="muted jr-small">${trRu('Отправляет Claude каждую анкету портала (операции, договор, финансы, бот) без фото и показывает, принял ли он её. Стоит копейки.')}</p>
        <button type="button" class="btn btn--small" data-set-aicheck${c?.busy ? ' disabled' : ''}>🤖 ${c?.busy ? trRu('Проверяю…') : trRu('Проверить ИИ')}</button>
        ${c?.error ? `<p class="md-status is-error" role="status">${esc(c.error)}</p>` : ''}
        ${c?.items ? `<p class="md-status is-${bad ? 'error' : 'ok'}" role="status">${bad ? `${trRu('Есть ошибки:')} ${bad}` : trRu('Все анкеты работают.')}</p><ul class="set-aicheck">${rows}</ul>` : ''}`;
    }
    const AI_ERR = {
      ai_no_key: 'Ключ ANTHROPIC_API_KEY не задан.', ai_bad_key: 'Ключ ИИ не подходит.', ai_limit: 'Достигнут месячный лимит расходов.',
      ai_busy: 'ИИ перегружен — попробуйте позже.', ai_unreachable: 'Нет связи с ИИ.', ai_bad_request: 'ИИ не принял анкету.',
      ai_too_big: 'Слишком большой запрос.', ai_refused: 'ИИ отказался отвечать.', ai_bot_off: 'Бот выключен.', ai_bot_budget: 'Бюджет бота на месяц исчерпан.', ai_task_off: 'Задача закрыта роли бота («Доступы»).'
    };
    const aiErrText = (code) => trRu(AI_ERR[code] || 'Не получилось. Попробуйте ещё раз.');

    /* ------------------------------------------------- Резервная копия базы */

    const mb = (n) => (!n ? '—' : n < 1048576 ? `${num(Math.max(1, Math.round(n / 1024)))} ${trRu('КБ')}` : `${num(n / 1048576, 1)} ${trRu('МБ')}`);
    const dt = (iso) => (iso ? new Date(iso).toLocaleString(window.STAFF_LOCALE || 'ru-RU', { timeZone: 'Asia/Bangkok', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
    const BK_KIND = { auto: trRu('📅 по расписанию на почту'), send: trRu('✉️ кнопкой на почту'), download: trRu('⬇️ скачана') };
    function bkResult(r) {
      if (r.status === 'ok') return r.kind === 'download' ? `✓ ${esc(r.by || '')}` : `✓ ${trRu('отправлена:')} ${esc(r.to)}`;
      if (r.status === 'too_big') return `⚠ ${trRu('большая для письма — ушло письмо без вложения')}`;
      return `<span class="set-bad">✗ ${esc(ERR[r.error] || r.error || trRu('ошибка'))}</span>`;
    }

    /** Скачать базу кнопкой, отправить на почту сейчас; раз в неделю — сама на почту владельцам и админам */
    function renderBackup() {
      const b = st.backup;
      if (!b) return `<section class="card set-sec"><p class="muted">${trRu('Не удалось загрузить сведения о резервной копии. Обновите страницу.')}</p></section>`;
      const last = b.lastAuto;
      const rows = b.history.map((r) => `<tr><td>${esc(dt(r.at))}</td><td>${esc(BK_KIND[r.kind] || r.kind)}${r.kind !== 'download' && r.by ? ` <small class="muted">${esc(r.by)}</small>` : ''}</td><td class="fin-num">${mb(r.gzBytes)}</td><td>${bkResult(r)}</td></tr>`).join('');
      const warn = [
        !b.mail ? trRu('⚠️ Почта портала не настроена (ключ Resend) — по расписанию письма не уйдут. Скачивайте копию кнопкой.') : '',
        b.mail && !b.to.length ? trRu('⚠️ Ни у одного владельца или админа нет почты в «Доступах» — отправлять некому.') : ''
      ].filter(Boolean).map((t) => `<p class="note">${esc(t)}</p>`).join('');
      return `<section class="card set-sec"><h3>💾 ${trRu('Резервная копия базы')}</h3>
        <p>${trRu('База сейчас:')} <b>${mb(b.bytes)}</b>. ${trRu('Копия — сжатый файл (.db.gz): заявки, клиенты, парк, брони, деньги, журнал, настройки. Фото техники и файлы наблюдателя хранятся отдельно и в копию не входят.')}</p>
        <div class="set-actions"><a class="btn btn--primary" href="/api/staff/backup/download" download data-set-bkdl>⬇️ ${trRu('Скачать базу')}</a>
          <button type="button" class="btn" data-set-bksend${st.busy ? ' disabled' : ''}>✉️ ${trRu('Отправить на почту сейчас')}</button></div>
        ${status(st.bkMsg)}${warn}
        <ul class="set-list">
          <li>📅 ${trRu('Раз в неделю, по понедельникам в 03:00, копия сама уходит на почту:')} <b>${b.to.length ? esc(b.to.join(', ')) : '—'}</b></li>
          <li>✈️ ${trRu('Бот в Telegram пишет владельцам и админам, что копия отправлена')} (${trRu('у кого указан Telegram ID в «Доступах»:')} ${b.telegram})</li>
          <li>⏭ ${trRu('Следующая отправка:')} <b>${Date.parse(b.next) <= Date.now() + 60000 ? trRu('в ближайшие полчаса') : esc(dt(b.next))}</b>${last ? ` · ${trRu('последняя по расписанию:')} ${esc(dt(last.at))} — ${bkResult(last)}` : ''}</li>
        </ul>
        <p class="mk-tip">${trRu('Почту получателей меняют во «Доступах»: туда уходят все владельцы и админы. Храните письма с копиями — из них можно восстановить портал.')}</p>
      </section>
      <section class="card set-sec"><h3>🗒 ${trRu('История копий')}</h3>
        ${rows ? `<div class="table-wrap"><table class="fin-table"><thead><tr><th>${trRu('Когда')}</th><th>${trRu('Что')}</th><th class="fin-num">${trRu('Размер')}</th><th>${trRu('Итог')}</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="muted">${trRu('Копий ещё не было.')}</p>`}
      </section>`;
    }
    async function reloadBackup() {
      st.backup = await api('/backup').catch(() => st.backup);
      ctx.rerender();
    }

    /* ------------------------------------------------- База знаний */

    /** Правила компании для клиентского бота, «Помощника» и сайта (блок «Условия аренды») */
    function renderKb() {
      const k = st.kb;
      if (!k) return `<section class="card set-sec"><p class="muted">${trRu('Не удалось загрузить базу знаний. Обновите страницу.')}</p></section>`;
      const intro = `<section class="card set-sec"><h3>📚 ${trRu('База знаний')}</h3>
        <p class="mk-text">${trRu('Правила и условия компании: доставка, часы выдачи и возврата, документы, залог. Клиентский бот (ИИ) и «Помощник» сотрудников отвечают по ним. Чего здесь нет — бот передаёт менеджеру.')}</p>
        <p class="mk-text">${trRu('Пункты с отметкой «🌐 Сайт» видны на сайте в блоке «Условия аренды» — на главной, в категориях и на странице каждой модели. Для английской, тайской и китайской версий сайта ИИ переводит пункт сам при сохранении.')}</p>
        ${k.ai ? '' : `<p class="note">⚠️ ${trRu('ИИ сейчас недоступен (нет ключа или исчерпан лимит) — переводы для сайта впишите руками, иначе на других языках сайта пункта не будет.')}</p>`}
        ${st.kbEdit === 'new' ? '' : `<div class="set-actions"><button type="button" class="btn btn--primary btn--small" data-set-kb-edit="new">＋ ${trRu('Добавить пункт')}</button></div>`}
        ${st.kbEdit ? '' : status(st.kbMsg)}</section>`;
      const items = k.items.map((x, i) => (st.kbEdit === x.id ? kbForm(x) : kbCard(x, i, k.items.length))).join('');
      const empty = k.items.length ? '' : `<section class="card set-sec"><p class="muted">${trRu('Пунктов пока нет.')}</p></section>`;
      return `${intro}${renderDelivery()}${st.kbEdit === 'new' ? kbForm(null) : ''}${items}${empty}`;
    }

    /** Цена доставки за одну поездку: калькулятор сайта, заявки с сайта, боты */
    function renderDelivery() {
      return `<section class="card set-sec"><h3>🚚 ${trRu('Доставка по Пхукету')}</h3>
        <p class="mk-text">${trRu('Цена за одну поездку: привезти технику клиенту или забрать её в конце аренды (туда и обратно — две поездки). По ней считает калькулятор на сайте, её пишет заявка с сайта и называют боты.')}</p>
        <p class="mk-text">${trRu('По всему Пхукету, место не важно. Днём — с 11:00 до 18:00; в другое время — сверхурочная цена. Мы открываемся в 10:00: к открытию (например, в аэропорт) водитель выезжает за час — обычно своя цена.')}</p>
        <form class="mk-form" data-set-delivery>
          <label class="field"><span>${trRu('Днём, 11:00–18:00: ฿ за поездку')}</span><input class="search" type="number" name="price" min="0" max="100000" step="1" inputmode="numeric" required value="${esc(String(st.kb.prices?.day ?? st.kb.delivery ?? 500))}"></label>
          <label class="field"><span>${trRu('В другое время (сверхурочно): ฿ за поездку')}</span><input class="search" type="number" name="overtime" min="0" max="100000" step="1" inputmode="numeric" required value="${esc(String(st.kb.prices?.overtime ?? 900))}"></label>
          <label class="field"><span>${trRu('К открытию в 10:00 (водитель выезжает за час): обычно ฿')}</span><input class="search" type="number" name="early" min="0" max="100000" step="1" inputmode="numeric" required value="${esc(String(st.kb.prices?.early ?? 800))}"></label>
          <button type="submit" class="btn btn--primary btn--small"${st.busy ? ' disabled' : ''}>${trRu('Сохранить')}</button>
          <p class="mk-tip">${trRu('Пункт о доставке в базе знаний поправится сам: старые цены заменятся на новые, и в переводах для сайта.')}</p>
          ${status(st.delMsg)}</form></section>`;
    }

    function kbCard(x, i, total) {
      const langs = st.kb.langs;
      const done = langs.filter((l) => x.tr[l]?.title && x.tr[l]?.body);
      const where = [x.client && trRu('🤖 Клиентский бот'), x.staff && trRu('💬 Помощник'), x.site && trRu('🌐 Сайт')].filter(Boolean);
      const tags = where.length ? where.map((w) => `<span class="set-badge set-badge--nodate">${esc(w)}</span>`).join(' ') : `<span class="set-badge set-badge--off">${trRu('нигде не используется')}</span>`;
      let trLine = '';
      if (x.site) {
        const miss = langs.filter((l) => !done.includes(l)).map((l) => KB_LANG[l] || l);
        trLine = miss.length ? ` <span class="warn jr-small">⚠️ ${trRu('нет перевода:')} ${esc(miss.join(', '))}</span>` : ` <span class="muted jr-small">✓ ${trRu('переводы: EN, TH, 中文')}</span>`;
      }
      const by = x.updatedAt ? `<span class="muted jr-small">${trRu('изменено')} ${esc(dt(x.updatedAt))}${x.updatedBy ? ` · ${esc(x.updatedBy)}` : ''}</span>` : '';
      return `<article class="card set-kb">
        <div class="set-kb__head"><b>${esc(x.icon ? `${x.icon} ` : '')}${esc(x.title)}</b>
          <span class="set-kb__btns">
            <button type="button" class="btn btn--small" data-set-kb-move="${x.id}" data-dir="-1"${i === 0 || st.busy ? ' disabled' : ''} aria-label="${esc(trRu('Выше'))}" title="${esc(trRu('Выше'))}">↑</button>
            <button type="button" class="btn btn--small" data-set-kb-move="${x.id}" data-dir="1"${i === total - 1 || st.busy ? ' disabled' : ''} aria-label="${esc(trRu('Ниже'))}" title="${esc(trRu('Ниже'))}">↓</button>
            <button type="button" class="btn btn--small" data-set-kb-edit="${x.id}"${st.kbEdit ? ' disabled' : ''}>✏️ ${trRu('Изменить')}</button>
          </span></div>
        <p class="set-kb__body">${esc(x.body)}</p>
        <div class="set-kb__tags">${tags}${trLine}</div>
        ${by}
      </article>`;
    }

    function kbForm(x) {
      const v = x || { icon: '', title: '', body: '', client: true, staff: true, site: false, tr: {} };
      const box = (name, on, label) => `<label class="check"><input type="checkbox" name="${name}"${on ? ' checked' : ''}> ${label}</label>`;
      const trFields = st.kb.langs.map((l) => `<div class="set-kb__lang"><b>${esc(KB_LANG[l] || l)}</b>
          <label class="field"><span>${trRu('Заголовок')}</span><input class="search" name="tr_${l}_title" maxlength="120" value="${esc(v.tr[l]?.title || '')}"></label>
          <label class="field"><span>${trRu('Текст')}</span><textarea class="search" name="tr_${l}_body" rows="3" maxlength="4000">${esc(v.tr[l]?.body || '')}</textarea></label></div>`).join('');
      return `<form class="card set-sec set-kb set-kb--edit mk-form" data-set-kb-form="${x ? x.id : ''}">
        <h3>${x ? `✏️ ${trRu('Изменить пункт')}` : `＋ ${trRu('Новый пункт')}`}</h3>
        <div class="set-kb__row">
          <label class="field set-kb__icon"><span>${trRu('Значок')}</span><input class="search" name="icon" maxlength="8" value="${esc(v.icon)}" placeholder="🚚"></label>
          <label class="field"><span>${trRu('Заголовок')}</span><input class="search" name="title" maxlength="120" required value="${esc(v.title)}" placeholder="${esc(trRu('Например: Доставка по Пхукету'))}"></label>
        </div>
        <label class="field"><span>${trRu('Текст (по-русски)')}</span><textarea class="search" name="body" rows="4" maxlength="4000" required placeholder="${esc(trRu('Например: Доставка по Пхукету — 500 ฿.'))}">${esc(v.body)}</textarea></label>
        <fieldset class="set-kb__where"><legend>${trRu('Где использовать')}</legend>
          ${box('client', v.client, trRu('🤖 Клиентский бот — отвечает клиентам по этому правилу'))}
          ${box('staff', v.staff, trRu('💬 «Помощник» сотрудников'))}
          ${box('site', v.site, trRu('🌐 Сайт — блок «Условия аренды»'))}
        </fieldset>
        <details class="set-kb__tr"><summary>🌐 ${trRu('Переводы для сайта')} (EN, TH, 中文)</summary>
          <p class="mk-tip">${trRu('Поменяли русский текст — ИИ переведёт заново при сохранении. Поправили перевод руками — сохранится как есть.')}</p>
          ${trFields}
          ${box('retranslate', false, trRu('Перевести заново (ИИ)'))}
        </details>
        <div class="set-actions"><button type="submit" class="btn btn--primary btn--small"${st.busy ? ' disabled' : ''}>${st.busy ? trRu('Сохраняю…') : trRu('Сохранить')}</button>
          <button type="button" class="btn btn--small" data-set-kb-cancel>${trRu('Отмена')}</button>
          ${x ? `<button type="button" class="btn btn--small btn--danger-text" data-set-kb-del="${x.id}">🗑 ${trRu('Удалить')}</button>` : ''}</div>
        ${status(st.kbMsg)}
      </form>`;
    }

    /** Сохранить пункт: ответ — весь список; перевод не вышел — пункт сохранён, предупреждаем */
    function saveKb(form) {
      const el = form.elements;
      const tr = Object.fromEntries(st.kb.langs.map((l) => [l, { title: el[`tr_${l}_title`].value, body: el[`tr_${l}_body`].value }]));
      const body = {
        id: form.dataset.setKbForm ? Number(form.dataset.setKbForm) : null, icon: el.icon.value, title: el.title.value, body: el.body.value,
        client: el.client.checked, staff: el.staff.checked, site: el.site.checked, tr, retranslate: el.retranslate.checked
      };
      st.busy = true;
      st.kbMsg = el.site.checked ? { kind: 'ok', text: trRu('Сохраняю и перевожу для сайта…') } : null;
      ctx.rerender();
      api('/kb/save', { body })
        .then((r) => {
          st.kb = r;
          st.kbEdit = null;
          const noTr = r.trError ? ` ${['ai_no_key', 'ai_limit', 'ai_bot_off', 'ai_bot_budget', 'ai_task_off'].includes(r.trError) ? trRu('Перевести для сайта не получилось: ИИ недоступен (нет ключа или исчерпан лимит). Впишите перевод руками или сохраните ещё раз позже.') : trRu('Перевести для сайта не получилось — сохраните ещё раз позже или впишите перевод руками.')}` : '';
          st.kbMsg = { kind: r.trError ? 'error' : 'ok', text: `${trRu('Сохранено. Боты отвечают по новому тексту сразу, на сайте — в течение пары минут.')}${noTr}` };
        })
        .catch((err) => { st.kbMsg = { kind: 'error', text: errText(err) }; })
        .finally(() => { st.busy = false; ctx.rerender(); });
    }

    /* ------------------------------------------------- Вид портала */

    /** Помощник у каждого сотрудника (кнопкой ✨ или строкой ввода) и анимации в «Игре» (все, важные, выкл.) */
    function renderLook() {
      const list = st.look?.staff;
      if (!list) return `<section class="card set-sec"><p class="muted">${trRu('Загрузка…')}</p></section>`;
      const anim = (p) => p.anim || 'all';
      const rows = list.map((p) => `<div class="set-look"><span><b>${esc(p.name)}</b> <span class="muted jr-small">${esc(p.email)}</span></span>
          <span class="set-look__sel">
          <select name="${esc(p.email)}" data-pref="assistant" data-was="${esc(p.assistant)}" aria-label="${esc(trRu('Помощник'))}">
            <option value="button"${p.assistant === 'button' ? ' selected' : ''}>${trRu('✨ Кнопка над «＋ Операция»')}</option>
            <option value="bar"${p.assistant === 'bar' ? ' selected' : ''}>${trRu('⌨️ Строка ввода внизу экрана')}</option>
          </select>
          <select name="${esc(p.email)}" data-pref="anim" data-was="${esc(anim(p))}" aria-label="${esc(trRu('Анимации в «Игре»'))}">
            <option value="all"${anim(p) === 'all' ? ' selected' : ''}>${trRu('🎬 Анимации: все')}</option>
            <option value="important"${anim(p) === 'important' ? ' selected' : ''}>${trRu('⭐ Анимации: только важные')}</option>
            <option value="off"${anim(p) === 'off' ? ' selected' : ''}>${trRu('⏸ Анимации: выкл.')}</option>
          </select></span></div>`).join('');
      return `<section class="card set-sec"><h3>🎨 ${trRu('Вид портала у сотрудников')}</h3>
        <p class="mk-text">${trRu('Помощник: кнопкой ✨ или строкой ввода, которая всегда видна внизу экрана. Сотрудник может поменять и сам — в окне помощника.')}</p>
        <p class="mk-text">${trRu('Анимации в «Игре»: все; только важные (деньги, ошибки, клиенты агентов, оплаты инвесторам); выкл. — техника и люди сразу на своих местах. Сотрудник может поменять и сам — кнопкой 🎬 в игре.')}</p>
        <form class="mk-form" data-set-look>${rows}
          <button type="submit" class="btn btn--primary btn--small">${trRu('Сохранить')}</button>${status(st.msg)}</form></section>${renderOffice()}`;
    }

    /** Сеть офиса — для «Игры»: вне рабочего времени «на месте» только те, кто работает через интернет офиса */
    function renderOffice() {
      const o = st.office;
      if (!o) return '';
      const when = (iso) => (iso ? new Date(iso).toLocaleString(window.STAFF_LOCALE || 'ru-RU', { timeZone: 'Asia/Bangkok', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
      const rows = o.nets.map((n) => `<li><code>${esc(n.net)}</code>${n.here ? ` <b>· ${trRu('вы сейчас в этой сети')}</b>` : ''}
          <span class="muted jr-small">· ${trRu('сохранил')} ${esc(n.by || '')} ${when(n.at)} · ${trRu('последний раз в сети:')} ${n.seenAt ? when(n.seenAt) : trRu('после перезапуска сервера ещё не видели')}</span>
          <button type="button" class="link jr-small" data-set-office-del="${esc(n.net)}">${trRu('забыть')}</button></li>`).join('');
      const btn = o.hereSaved
        ? `<p class="mk-text">✓ ${trRu('Вы сейчас в сети офиса.')}</p>`
        : `<button type="button" class="btn btn--primary btn--small" data-set-office-add>📍 ${trRu('Мы сейчас в офисе — запомнить эту сеть')}</button>`;
      return `<section class="card set-sec"><h3>📍 ${trRu('Сеть офиса — для «Игры»')}</h3>
        <p class="mk-text">${trRu('С 10:00 до 19:00 любое действие в портале — «на месте», сеть не важна. До 10:00 и после 19:00 «на месте» только те, кто работает в портале через интернет офиса (Wi-Fi). Остальные — «📱 на связи вне офиса»: в «Команде» есть, в офисе фигурки нет.')}</p>
        <p class="mk-text">${trRu('Нажмите кнопку, когда вы в офисе и подключены к Wi-Fi офиса. Сменился интернет офиса (роутер, провайдер) — нажмите ещё раз. Адреса сотрудников не сохраняются.')}</p>
        ${rows ? `<ul class="set-list">${rows}</ul>` : `<p class="muted">${trRu('Сеть офиса не задана — вечером «на месте» все, кто работает в портале.')}</p>`}
        ${btn}${status(st.officeMsg)}</section>`;
    }

    /* ------------------------------------------------- Расчётный час */

    /** До какого часа возвращают технику в последний день аренды (план; факт — возврат в портале или в группе) */
    function renderCheckout() {
      const time = st.data.checkout?.time || '16:00';
      return `<section class="card set-sec"><h3>🕓 ${trRu('Расчётный час')}</h3>
        <p class="mk-text">${trRu('До какого часа клиент возвращает технику в последний день аренды. По нему — план выдач и возвратов в «Игре» («Завтра 16:00 ↩»), «освободится» в «Парке» и «просрочено». Если в договоре указано время возврата на этот день — берётся время из договора.')}</p>
        <p class="mk-text">${trRu('Это план. Свободной технику делает только факт — возврат в портале или отчёт в рабочей группе. Срок прошёл, а возврата нет — техника занята дальше, через 30 минут — «просрочено». День возврата для новых броней занят: сайт и боты не предлагают технику с этого дня.')}</p>
        <form class="mk-form" data-set-checkout>
          <label class="field"><span>${trRu('Расчётный час')}</span><input class="search" type="time" name="time" value="${esc(time)}" step="900" required></label>
          <button type="submit" class="btn btn--primary btn--small">${trRu('Сохранить')}</button>${status(st.msg)}</form></section>`;
    }

    /* ------------------------------------------------ Статьи платежей */

    // Строки, которые сейчас правят (до «Сохранить»); null — как на сервере
    const catBase = () => (st.cats?.list || []).map((c) => ({ key: c.key, ru: c.ru, en: c.en, th: c.th, off: c.off, system: c.system }));
    const catRows = () => st.catRows || catBase();

    /** За что платит клиент: «Приход», доплата и удержания при возврате — один список */
    function renderCats() {
      const c = st.cats;
      if (!c) return `<section class="card set-sec"><p class="muted">${trRu('Не удалось загрузить статьи платежей. Обновите страницу.')}</p></section>`;
      const rows = catRows();
      const row = (x, i) => `<div class="set-cat-row${x.off ? ' is-off' : ''}" data-set-cat="${esc(x.key || '')}" data-system="${x.system ? 1 : 0}">
          <span class="set-cat-move">
            <button type="button" class="icon-btn icon-btn--plain" data-set-cat-move="${i}" data-dir="-1"${i ? '' : ' disabled'} aria-label="${trRu('Выше')}">↑</button>
            <button type="button" class="icon-btn icon-btn--plain" data-set-cat-move="${i}" data-dir="1"${i < rows.length - 1 ? '' : ' disabled'} aria-label="${trRu('Ниже')}">↓</button>
          </span>
          <span class="set-cat-names">
            <input class="search" name="ru_${i}" value="${esc(x.ru)}" placeholder="Русский" aria-label="Русский" maxlength="60"${x.key ? ' required' : ''}>
            <input class="search" name="en_${i}" value="${esc(x.en)}" placeholder="English" aria-label="English" maxlength="60">
            <input class="search" name="th_${i}" value="${esc(x.th)}" placeholder="ไทย" aria-label="ไทย" maxlength="60">
          </span>
          <span class="set-cat-tail">${x.system ? `<span class="muted jr-small">🔒 ${trRu('системная')}</span>`
            : `<label class="check jr-small"><input type="checkbox" name="off_${i}"${x.off ? ' checked' : ''}> ${trRu('скрыть')}</label>`}
            ${x.key ? '' : `<button type="button" class="icon-btn icon-btn--plain" data-set-cat-del="${i}" aria-label="${trRu('Убрать')}">✕</button>`}</span>
        </div>`;
      return `<section class="card set-sec"><h3>💰 ${trRu('Статьи платежей')}</h3>
        <p class="mk-text">${trRu('За что платит клиент. Статью выбирают в «＋ Операция»: «Приход», а при возврате техники — «Доплата клиента» и «Удержано из залога». Статья видна во «Финансах», в Daily Report бухгалтера и в отчёте в группе.')}</p>
        <p class="mk-text">${trRu('Аренда, Залог и Прочее — системные: переименовать можно, скрыть нельзя. Скрытая статья больше не предлагается, старые записи с ней остаются как были. Пустые EN и TH при сохранении переведёт ИИ.')}</p>
        <form class="mk-form" data-set-cats data-nodraft>
          <div class="set-cats">${rows.map(row).join('')}</div>
          <button type="button" class="link" data-set-cat-add>＋ ${trRu('Добавить статью')}</button>
          <div class="set-actions"><button type="submit" class="btn btn--primary btn--small"${st.busy ? ' disabled' : ''}>${trRu('Сохранить')}</button>
            ${st.catRows ? `<button type="button" class="btn btn--small" data-set-cat-reset>${trRu('Отменить правки')}</button>` : ''}</div>
          ${status(st.catsMsg)}</form></section>`;
    }

    /** Что сейчас в форме статей (с порядком и новыми строками) */
    function readCats(form) {
      return [...form.querySelectorAll('[data-set-cat]')].map((r, i) => ({
        key: r.dataset.setCat || '', system: r.dataset.system === '1',
        ru: form.elements[`ru_${i}`].value.trim(), en: form.elements[`en_${i}`].value.trim(), th: form.elements[`th_${i}`].value.trim(),
        off: Boolean(form.elements[`off_${i}`]?.checked)
      }));
    }

    /** Русское название поменяли, а перевод не трогали — перевод очищаем: переведёт ИИ */
    function catsBody(rows) {
      const was = new Map((st.cats?.list || []).map((c) => [c.key, c]));
      return rows.map((x) => {
        const old = was.get(x.key);
        const renamed = old && old.ru !== x.ru;
        return { key: x.key || undefined, ru: x.ru, en: renamed && x.en === old.en ? '' : x.en, th: renamed && x.th === old.th ? '' : x.th, off: x.off };
      });
    }

    /** Интервалы ТО по типу техники: запись с маслом в сервисной книжке сдвигает «следующее ТО» */
    function renderCare() {
      const c = st.care;
      if (!c) return `<section class="card set-sec"><p class="muted">${trRu('Загрузка…')}</p></section>`;
      const TYPE = { scooter: trRu('🛵 Скутер'), motorcycle: trRu('🏍 Мотоцикл'), car: trRu('🚗 Автомобиль') };
      const rows = Object.keys(TYPE).map((type) => `<div class="set-care-row"><b>${TYPE[type]}</b>
          <label class="field"><span>${trRu('каждые, км')}</span><input class="search" name="${type}_km" inputmode="numeric" value="${esc(c.intervals[type].km)}" required></label>
          <label class="field"><span>${trRu('или, месяцев')}</span><input class="search" name="${type}_months" inputmode="numeric" value="${esc(c.intervals[type].months)}" required></label>
          <span class="muted jr-small">${trRu('по умолчанию')}: ${num(c.defaults[type].km)} ${trRu('км')} / ${c.defaults[type].months} ${trRu('мес.')}</span></div>`).join('');
      return `<section class="card set-sec"><h3>🔧 ${trRu('ТО техники: интервалы')}</h3>
        <p class="mk-text">${trRu('Механик пишет в сервисной книжке техники («Парк» → карточка → «Сервисная книжка» или «＋ Операция» → «ТО»), что сделали: масло, фильтры, тормоза, шины. Запись с моторным маслом сдвигает «следующее ТО»: пробег + км, дата + месяцы — что наступит раньше.')}</p>
        <p class="mk-text">${trRu('За 10% интервала (не меньше 300 км) или за 14 дней техника попадает в фильтр «Нужно ТО» в «Парке» и в панель механика в «Игре».')}</p>
        <form class="mk-form" data-set-care>${rows}
          ${c.canEdit ? `<button type="submit" class="btn btn--primary btn--small">${trRu('Сохранить')}</button>` : ''}${status(st.careMsg)}</form></section>
        ${renderPrep(c)}`;
    }

    /** «Подготовка к выдаче»: заявка механику во вкладку «🔧 Сервис» перед бронью (включает владелец или админ) */
    function renderPrep(c) {
      const p = c.prep;
      if (!p) return '';
      const TYPE = { scooter: trRu('🛵 Скутеры'), motorcycle: trRu('🏍 Мотоциклы'), car: trRu('🚗 Автомобили') };
      const DAYS = [[0, trRu('в день выдачи')], [1, trRu('накануне (за 1 день)')], [2, trRu('за 2 дня')], [3, trRu('за 3 дня')]];
      const off = c.canEdit ? '' : ' disabled';
      return `<section class="card set-sec"><h3>🧽 ${trRu('Подготовка к выдаче')}</h3>
        <p class="mk-text">${trRu('Если включить, по каждой брони портал сам поставит механику заявку «Подготовка к выдаче» во вкладку «🔧 Сервис»: какая техника, к какому дню и что сделать. Бронь отменили — заявка закроется сама.')}</p>
        <form class="mk-form" data-set-prep>
          <label class="check"><input type="checkbox" name="on"${p.on ? ' checked' : ''}${off}> <b>${trRu('Включено')}</b></label>
          <label class="field"><span>${trRu('Когда ставить заявку')}</span><select name="days"${off}>${DAYS.map(([n, label]) => `<option value="${n}"${p.days === n ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
          <fieldset class="set-prep-types"><legend>${trRu('Какой технике')}</legend>
            ${(c.prepTypes || Object.keys(TYPE)).map((type) => `<label class="check"><input type="checkbox" name="t_${type}"${p.types.includes(type) ? ' checked' : ''}${off}> ${TYPE[type] || esc(type)}</label>`).join('')}</fieldset>
          <label class="field"><span>${trRu('Что сделать (видит механик)')}</span><textarea class="search" name="text" rows="3" maxlength="500"${off}>${esc(p.text)}</textarea></label>
          ${c.canEdit ? `<button type="submit" class="btn btn--primary btn--small">${trRu('Сохранить')}</button>` : `<p class="muted">${trRu('Менять могут владелец и админ.')}</p>`}${status(st.prepMsg)}</form></section>`;
    }

    /* ------------------------------------------------------------ Отчёты */

    /** Отчёты в Telegram: маркетинг, продажи (с разбором переписки ИИ), сервис; итог недели */
    function renderReports() {
      const r = st.reports;
      if (!r) return `<section class="card set-sec"><p class="muted">${trRu('Загрузка…')}</p></section>`;
      const s = r.settings;
      const ROLE = { admin: trRu('админ'), owner: trRu('владелец') };
      const box = (name, on, label, note) => `<label class="check"><input type="checkbox" name="${name}"${on ? ' checked' : ''}> ${label}</label>${note ? `<p class="muted jr-small set-indent">${note}</p>` : ''}`;
      const people = r.people.length
        ? r.people.map((p) => `<label class="check"><input type="checkbox" name="to" value="${p.id}"${p.on ? ' checked' : ''}> ${esc(p.name)} <span class="muted">(${esc(ROLE[p.role] || p.role)})</span>${p.telegram ? '' : ` <span class="set-dot set-dot--warn">${trRu('Telegram не привязан')}</span>`}</label>`).join('')
        : `<p class="muted">${trRu('В «Доступах» нет владельца или админа.')}</p>`;
      const busy = st.busy ? ' disabled' : '';
      return `<section class="card set-sec"><h3>📊 ${trRu('Отчёты в Telegram')}</h3>
        <p class="mk-text">${trRu('Каждый вечер бот присылает лично три сообщения: 📣 Маркетинг (сайты, переписка, откуда заявки), 💼 Продажи (заявки, брони, деньги, по сотрудникам и разбор переписки ИИ — почему клиенты ушли без заявки, ошибки бота) и 🔧 Сервис (выдачи и возвраты, просрочки, ремонт, документы, завтра).')}</p>
        <p class="mk-text">${trRu('В рабочую группу — продажи и сервис общими цифрами: без денег, сотрудников и разбора. По понедельникам — итог прошлой недели со сравнением с неделей раньше.')}</p>
        <form class="mk-form" data-set-reports>
          ${box('on', s.on, `<b>${trRu('Присылать отчёты')}</b>`)}
          <label class="field"><span>${trRu('Каждый день в (по Бангкоку)')}</span><input class="search" type="time" name="time" value="${esc(s.time)}" required></label>
          ${box('weekly', s.weekly, trRu('Итог недели — по понедельникам'))}
          <label class="field"><span>${trRu('Итог недели в (по Бангкоку)')}</span><input class="search" type="time" name="weeklyTime" value="${esc(s.weeklyTime)}" required></label>
          ${box('group', s.group, trRu('Копию — в рабочую группу Telegram'), r.groupBound ? '' : esc(trRu('Рабочая группа Telegram не привязана (/bind в группе).')))}
          ${box('ai', s.ai, trRu('Разбор переписки ИИ'), esc(r.aiKey ? trRu('Разбирает бот ② «Распознавание и обработка» («🤖 ИИ-боты»): его модель, расход — в его бюджете и общем лимите, примерно 2–5 $ в месяц.') : trRu('На сервере нет ключа ИИ — разбора не будет.')))}
          <fieldset class="set-prep-types"><legend>${trRu('Кому лично')}</legend>${people}</fieldset>
          <p class="muted jr-small">${trRu('Отчёт придёт тому, кто привязал свой Telegram кнопкой «🔗 Привязать мой Telegram» ниже (каждый — в своём портале) или у кого в «Доступах» указан Telegram ID и кто хотя бы раз нажал «Start» у бота.')}</p>
          <button type="submit" class="btn btn--primary btn--small"${busy}>${trRu('Сохранить')}</button>
          ${status(st.repMsg)}
        </form></section>
        <section class="card set-sec"><h3>📨 ${trRu('Прислать сейчас')}</h3>
          <p class="mk-text">${trRu('Отчёт придёт только вам — в группу не уходит. Собрать его с разбором ИИ — до минуты.')}</p>
          ${r.meTelegram
    ? `<p class="muted jr-small">✅ ${trRu('Ваш Telegram привязан.')}${r.linkUrl ? ` <a href="${esc(r.linkUrl)}" target="_blank" rel="noopener">${trRu('Привязать другой')}</a>` : ''}</p>`
    : `<p class="md-status is-error">${esc(trRu('Ваш Telegram не привязан — боту некуда прислать отчёт.'))}</p>
          ${r.linkUrl ? `<div class="set-actions"><a class="btn btn--primary btn--small" href="${esc(r.linkUrl)}" target="_blank" rel="noopener">🔗 ${trRu('Привязать мой Telegram')}</a>
            <button type="button" class="btn btn--small" data-set-rep-check${busy}>${trRu('Проверить')}</button></div>
          <p class="muted jr-small">${trRu('Откроется бот — нажмите в нём «Start», потом здесь «Проверить». Ссылка действует 30 минут.')}</p>` : ''}`}
          <div class="set-actions">
            <button type="button" class="btn btn--small" data-set-rep-send="day"${busy}>${st.repSending === 'day' ? trRu('Готовлю…') : `📊 ${trRu('Отчёт за день')}`}</button>
            <button type="button" class="btn btn--small" data-set-rep-send="week"${busy}>${st.repSending === 'week' ? trRu('Готовлю…') : `🗓 ${trRu('Итог прошлой недели')}`}</button>
          </div>
          ${status(st.repSendMsg)}
          ${repLast(r.last)}
          <p class="muted jr-small">${trRu('В Telegram: напишите боту лично /report — отчёт за день, /report week — итог прошлой недели (владелец и админ). В рабочей группе /report — версия для группы.')}</p>
        </section>`;
    }

    /** Последняя отправка: когда, кому дошло, кому нет и почему */
    function repLast(l) {
      if (!l) return '';
      const WHY = { no_telegram_id: trRu('Telegram не привязан'), no_start: trRu('не нажал(а) «Старт» у бота'), send_failed: trRu('Telegram не принял') };
      const when = new Date(l.at).toLocaleString(window.STAFF_LOCALE || 'ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' });
      const parts = [];
      if (l.delivered?.length) parts.push(`✅ ${trRu('дошёл')}: ${l.delivered.map(esc).join(', ')}`);
      for (const f of l.failed || []) parts.push(`⚠️ ${esc(f.name)}: ${esc(WHY[f.why] || f.why)}`);
      if (l.group) parts.push(l.group === 'sent' ? `✅ ${trRu('группа')}` : `⚠️ ${trRu('группа: не отправилось')}`);
      if (l.ai && l.ai !== 'ok' && l.ai !== 'off') parts.push(`⚠️ ${trRu('разбор ИИ не получился')}`);
      if (l.error) parts.push(`⚠️ ${esc(l.error)}`);
      return `<p class="muted jr-small">${trRu('Последний отчёт')}: ${esc(when)} (${l.kind === 'week' ? trRu('неделя') : trRu('день')}${l.manual ? `, ${trRu('вручную')}` : ''})${parts.length ? ` — ${parts.join(' · ')}` : ''}</p>`;
    }

    /* ------------------------------------------------- Внутренние заявки */

    /** Куда сообщать о внутренних заявках: лично в Telegram, в рабочие группы Telegram и WhatsApp */
    function renderTasks() {
      const n = st.tasks;
      if (!n) return `<section class="card set-sec"><p class="muted">${trRu('Загрузка…')}</p></section>`;
      const box = (name, on, label, note) => `<label class="check"><input type="checkbox" name="${name}"${on ? ' checked' : ''}> ${label}</label>${note ? `<p class="muted jr-small set-indent">${note}</p>` : ''}`;
      return `<section class="card set-sec"><h3>🗂 ${trRu('Внутренние заявки: куда сообщать')}</h3>
        <p class="mk-text">${trRu('Новая заявка, смена исполнителя, «выполнена» и «отменена». Комментарии — только лично.')}</p>
        <form class="mk-form" data-set-tasks>
          ${box('dm', n.dm, trRu('Лично в Telegram — исполнителю (и тому, кто поставил, когда готово)'), trRu('Придёт тем, у кого во вкладке «Доступы» указан Telegram ID и кто нажал «Старт» у бота.'))}
          ${box('tg', n.tg, trRu('В рабочую группу Telegram'), n.tgGroup ? '' : esc(trRu('Рабочая группа Telegram не привязана (вкладка «Связь»).')))}
          ${box('wa', n.wa, trRu('В рабочую группу WhatsApp'), n.waGroup ? `${trRu('Группа:')} «${esc(n.waGroup)}»${n.waConnected ? '' : ` — ${trRu('бот сейчас не на связи')}`}` : esc(trRu('Группа WhatsApp для заявок не выбрана (вкладка «Связь»).')))}
          <button type="submit" class="btn btn--primary btn--small">${trRu('Сохранить')}</button>
          ${status(st.msg)}
        </form></section>`;
    }

    /* ------------------------------------------------------------ Скидки */

    function renderDiscounts() {
      const s = st.data.discounts;
      const w = st.wabot;
      const ch = (v, label) => `<label class="mk-radio"><input type="radio" name="channels" value="${v}"${s.channels === v ? ' checked' : ''}> ${esc(label)}</label>`;
      // Группа Telegram: настоящее название; другую — по ссылке (выбрать группу в Telegram)
      let tgLine;
      if (!s.telegram) tgLine = ('<p class="warn">Telegram-' + trRu('бот не подключён (вкладка «Ключи») — в Telegram писать некуда.') + '</p>');
      else {
        const name = s.tgChat ? (s.tgTitle ? `«${esc(s.tgTitle)}»` : trRu('без названия')) : '';
        tgLine = `<div class="set-disc-tg">
          <p class="mk-text">${s.tgChat
            ? `✅ ${trRu('Группа')} Telegram: <b>${name}</b>${s.tgIsStaff ? (' <span class="muted">— ' + trRu('это рабочая группа') + '</span>') : ''}${s.tgFound ? '' : (' <span class="warn">— ' + trRu('бот не видит группу (его удалили?)') + '</span>')}`
            : trRu('⚠️ Группа Telegram не выбрана.')}</p>
          <div class="set-actions">
            <button type="button" class="btn btn--small" data-set-disc-tglink>🔗 ${s.tgChat ? trRu('Привязать другую группу') : trRu('Привязать группу')}</button>
            ${s.staffTgGroup && !s.tgIsStaff ? `<button type="button" class="btn btn--small" data-set-disc-staff>${trRu('Рабочая группа')}${s.staffTgTitle ? ` «${esc(s.staffTgTitle)}»` : ''}</button>` : ''}
            ${s.tgChat ? ('<button type="button" class="link jr-small" data-set-disc-unbind>' + trRu('отвязать') + '</button>') : ''}
          </div>
          ${s.tgLink ? `<div class="set-disc-link">
            <a class="btn btn--primary btn--small" href="${esc(s.tgLink.url)}" target="_blank" rel="noopener">${trRu('Открыть Telegram и выбрать группу')}</a>
            <ol class="jr-steps"><li>${trRu('Нажмите кнопку — откроется Telegram (на телефоне или компьютере).')}</li><li>${trRu('Выберите группу из списка. Если бота там нет — Telegram добавит его.')}</li>
              <li>${trRu('Нажмите «Запустить» / «Start», если Telegram спросит. В группе бот напишет «✅ Сюда будут приходить запросы на скидки».')}</li></ol>
            <label class="field"><span>${trRu('Или скопируйте ссылку и откройте её на телефоне')}</span><input class="search" readonly value="${esc(s.tgLink.url)}" data-set-copy></label>
            <p class="muted jr-small">⏳ ${trRu('Ждём привязку… Ссылка действует 30 минут, сработает один раз.')}</p></div>` : ''}
        </div>`;
      }
      const waConnected = w && w.status === 'connected';
      const groups = waConnected ? groupOptions(w.groups, s.waGroup) : '';
      const waField = waConnected
        ? `${staleNote(w)}<label class="field"><span>${trRu('Группа WhatsApp для скидок')}</span><select class="search" name="waGroup"><option value="">— ${trRu('не выбрана')} —</option>${groups}</select></label>
           <p class="mk-tip">${trRu('Пишет номер клиентского бота')} ${esc(phoneText(w.me?.id))}. ${trRu('Одобрить — ответить на сообщение «+», отклонить')} — «-».</p>`
        : ('<p class="warn">WhatsApp-' + trRu('бот не подключён (вкладка «Связь») — группу WhatsApp выбрать нельзя.') + '</p>');
      const waJoin = waConnected ? `<form class="mk-form set-disc-join" data-set-disc-join>
          <label class="field"><span>${trRu('Другая группа WhatsApp — по ссылке-приглашению')}</span><input class="search" name="invite" placeholder="https://chat.whatsapp.com/…" autocomplete="off"></label>
          <p class="mk-tip">${trRu('В WhatsApp: группа → «Пригласить по ссылке» → «Копировать ссылку». Бот вступит в группу, и она станет группой для скидок.')}</p>
          <button type="submit" class="btn btn--small">${trRu('Подключить группу')}</button>
        </form>` : '';
      return `<section class="card set-sec"><h3>💸 ${trRu('Скидки')}</h3>
        <form class="mk-form" data-set-disc>
          <label class="field"><span>${trRu('Нужно одобрение, если скидка больше,')} %</span><input class="search" name="approvePct" inputmode="decimal" value="${esc(s.approvePct)}"></label>
          <p class="mk-tip">${trRu('Больше этого — запрос владельцу и админам, пока не одобрят, договор не подписать и технику не выдать. Владелец и админ дают любую скидку сразу.')}</p>
          <label class="field"><span>${trRu('Сообщать в группу о скидках больше,')} %</span><input class="search" name="notifyPct" inputmode="decimal" value="${esc(s.notifyPct)}"></label>
          <div class="mk-label">${trRu('Куда писать о скидках')}</div>
          ${ch('tg', 'Telegram')}${ch('wa', 'WhatsApp')}${ch('both', trRu('Telegram и WhatsApp'))}
          ${tgLine}
          <p class="mk-tip">${trRu('В Telegram под запросом — кнопки «Одобрить / Отклонить». Нажать могут владелец и админы с Telegram ID во вкладке «Доступы». Одобрить можно и в портале: «Финансы» → «Скидки».')}</p>
          ${waField}
          <label class="field"><span>${trRu('Причины скидки (по одной в строке; «Другое» — всегда есть, с комментарием)')}</span><textarea class="search" name="reasons" rows="8">${esc(s.reasons.join('\n'))}</textarea></label>
          <button type="submit" class="btn btn--primary btn--small">${trRu('Сохранить')}</button>
          ${status(st.msg)}
        </form>
        ${waJoin}
      </section>`;
    }

    async function saveDisc(body, okText) {
      await act(async () => {
        const r = await api('/settings/discounts', { body });
        st.data.discounts = r.settings;
        if (r.joined && st.wabot) st.wabot = await api('/wabot').catch(() => st.wabot);
        if (typeof okText === 'function') okText = okText(r);
        return r;
      }, okText);
      ctx.rerender();
    }

    /* ---------------------------------------------------------- События */

    async function act(fn, okText, where = 'msg') {
      if (st.busy) return;
      st.busy = true;
      try {
        const r = await fn();
        const text = typeof okText === 'function' ? okText(r) : okText;
        st[where] = text ? { kind: 'ok', text } : null;
        return true;
      } catch (err) {
        st[where] = { kind: 'error', text: errText(err) };
        return false;
      } finally {
        st.busy = false;
      }
    }

    async function reloadAll() {
      await load();
    }

    function onClick(event) {
      const el = event.target;
      if (!el.closest('.set')) return false;
      const copy = el.closest('[data-set-copy]');
      if (copy) {
        navigator.clipboard?.writeText(copy.dataset.setCopy).then(() => { st.finMsg = { kind: 'ok', text: trRu('Почта робота скопирована.') }; ctx.rerender(); }).catch(() => null);
        return true;
      }
      if (el.closest('[data-set-rep-check]')) {
        if (st.busy) return true;
        act(async () => {
          st.reports = await api('/settings/reports');
          if (!st.reports.meTelegram) throw Object.assign(new Error('no_telegram_id'), { code: 'no_telegram_id' });
          return st.reports;
        }, () => trRu('Telegram привязан — отчёты будут приходить туда.'), 'repSendMsg').then(() => ctx.rerender());
        ctx.rerender();
        return true;
      }
      const repSend = el.closest('[data-set-rep-send]');
      if (repSend) {
        if (st.busy) return true;
        const kind = repSend.dataset.setRepSend;
        st.repSending = kind;
        act(async () => {
          const r = await api('/settings/reports/send', { body: { kind } });
          st.reports = r;
          if (!r.delivered) throw Object.assign(new Error(r.failed || 'send_failed'), { code: r.failed === 'no_start' ? 'rep_no_start' : 'rep_send_failed' });
          return r;
        }, (r) => (r.ai && r.ai !== 'ok' && r.ai !== 'off' ? trRu('Отчёт отправлен вам в Telegram, но разбор ИИ не получился — подробности в самом отчёте.') : trRu('Отчёт отправлен вам в Telegram.')), 'repSendMsg')
          .then(() => { st.repSending = null; ctx.rerender(); });
        ctx.rerender();
        return true;
      }
      if (el.closest('[data-set-finsheet-check]')) {
        act(() => api('/settings/fin-sheet/check', { body: {} }).then((r) => {
          st.finSheet = r;
          if (!r.ok) throw Object.assign(new Error(r.error), { code: `fin_${r.error}` });
          return r;
        }), (r) => `✓ ${trRu('Робот может писать в таблицу')}${r.title ? ` «${r.title}»` : ''}. ${trRu('Отчёты, которые ждали, запишутся в ближайшую минуту.')}`, 'finMsg')
          .then(() => ctx.rerender());
        ctx.rerender();
        return true;
      }
      if (el.closest('[data-set-aicheck]')) {
        if (st.aiCheck?.busy) return true;
        st.aiCheck = { busy: true, items: null, error: null };
        ctx.rerender();
        api('/settings/ai/check', { body: {} })
          .then((r) => { st.aiCheck = { busy: false, items: r.items, error: null }; })
          .catch((err) => { st.aiCheck = { busy: false, items: null, error: errText(err) }; })
          .finally(() => ctx.rerender());
        return true;
      }
      if (el.closest('[data-set-phoneadd]')) {
        const box = document.querySelector('[data-set-phones]');
        if (box && box.children.length < 6) box.insertAdjacentHTML('beforeend', phoneRow({ number: '', header: true }, box.children.length));
        return true;
      }
      const pdel = el.closest('[data-set-phonedel]');
      if (pdel) { pdel.closest('[data-set-phone]').remove(); return true; }
      if (el.closest('[data-set-resolve]')) {
        const form = el.closest('form');
        api('/site-contacts/resolve', { body: { link: form.elements.mapLink.value.trim() } })
          .then((r) => {
            form.elements.lat.value = r.point.lat;
            form.elements.lng.value = r.point.lng;
            st.siteMsg = { kind: 'ok', text: `${trRu('Точка:')} ${r.point.lat}, ${r.point.lng}. ${trRu('Нажмите «Сохранить».')}` };
          })
          .catch((err) => { st.siteMsg = { kind: 'error', text: errText(err) }; })
          .finally(showSiteMsg);
        return true;
      }
      if (el.closest('[data-set-bkdl]')) {
        // Скачивание идёт обычной ссылкой; историю обновим, когда сервер соберёт копию
        st.bkMsg = { kind: 'ok', text: trRu('Собираю копию — скачивание начнётся через несколько секунд.') };
        setTimeout(() => ctx.rerender(), 0);
        setTimeout(reloadBackup, 4000);
        return false;
      }
      if (el.closest('[data-set-bksend]')) {
        if (st.busy) return true;
        st.busy = true;
        st.bkMsg = { kind: 'ok', text: trRu('Отправляю копию на почту…') };
        ctx.rerender();
        api('/backup/send', { method: 'POST' })
          .then((r) => { st.bkMsg = { kind: 'ok', text: r.status === 'too_big' ? trRu('Копия больше предела для письма — ушло письмо без вложения. Скачайте копию кнопкой.') : `${trRu('Копия отправлена:')} ${r.to.join(', ')}` }; })
          .catch((err) => { st.bkMsg = { kind: 'error', text: errText(err) }; })
          .finally(() => { st.busy = false; reloadBackup(); });
        return true;
      }
      const offDel = el.closest('[data-set-office-del]');
      if (el.closest('[data-set-office-add]') || offDel) {
        const body = offDel ? { action: 'remove', net: offDel.dataset.setOfficeDel } : { action: 'add' };
        act(async () => { st.office = await api('/office-net', { body }); }, offDel ? trRu('Сеть убрана.') : trRu('Сеть офиса сохранена.'), 'officeMsg').then(() => ctx.rerender());
        return true;
      }
      const catForm = el.closest('[data-set-cats]');
      if (catForm && el.closest('[data-set-cat-add], [data-set-cat-move], [data-set-cat-del], [data-set-cat-reset]')) {
        const rows = readCats(catForm);
        const move = el.closest('[data-set-cat-move]');
        const del = el.closest('[data-set-cat-del]');
        if (el.closest('[data-set-cat-add]')) {
          // Больше 40 статей сервер не примет
          if (rows.length >= 40) { st.catsMsg = { kind: 'error', text: trRu('Статей уже 40 — скройте или переименуйте ненужные.') }; ctx.rerender(); return true; }
          rows.push({ key: '', ru: '', en: '', th: '', off: false, system: false });
        }
        if (move) {
          const i = Number(move.dataset.setCatMove);
          const j = i + Number(move.dataset.dir);
          if (rows[j]) [rows[i], rows[j]] = [rows[j], rows[i]];
        }
        if (del) rows.splice(Number(del.dataset.setCatDel), 1);
        st.catRows = el.closest('[data-set-cat-reset]') ? null : rows;
        st.catsMsg = null;
        ctx.rerender();
        if (el.closest('[data-set-cat-add]')) document.querySelector(`[data-set-cats] [name="ru_${rows.length - 1}"]`)?.focus();
        return true;
      }
      const view = el.closest('[data-set-view]');
      if (view) { st.view = view.dataset.setView; st.msg = null; st.editing = null; st.paying = null; st.kbEdit = null; st.kbMsg = null; st.delMsg = null; ctx.rerender(); return true; }
      const kbEdit = el.closest('[data-set-kb-edit]');
      if (kbEdit) { st.kbEdit = kbEdit.dataset.setKbEdit === 'new' ? 'new' : Number(kbEdit.dataset.setKbEdit); st.kbMsg = null; ctx.rerender(); return true; }
      if (el.closest('[data-set-kb-cancel]')) { st.kbEdit = null; st.kbMsg = null; ctx.rerender(); return true; }
      const kbMove = el.closest('[data-set-kb-move]');
      if (kbMove) {
        if (st.busy) return true;
        st.busy = true;
        api('/kb/move', { body: { id: Number(kbMove.dataset.setKbMove), dir: Number(kbMove.dataset.dir) } })
          .then((r) => { st.kb = r; st.kbMsg = null; })
          .catch((err) => { st.kbMsg = { kind: 'error', text: errText(err) }; })
          .finally(() => { st.busy = false; ctx.rerender(); });
        return true;
      }
      const kbDel = el.closest('[data-set-kb-del]');
      if (kbDel) {
        if (!window.confirm(trRu('Удалить пункт? Боты и сайт перестанут о нём говорить.'))) return true;
        act(async () => { st.kb = await api('/kb/delete', { body: { id: Number(kbDel.dataset.setKbDel) } }); st.kbEdit = null; }, trRu('Пункт удалён.'), 'kbMsg').then(() => ctx.rerender());
        return true;
      }
      const edit = el.closest('[data-set-edit]');
      if (edit) { st.editing = edit.dataset.setEdit === 'new' ? 'new' : Number(edit.dataset.setEdit); st.paying = null; st.msg = null; ctx.rerender(); return true; }
      if (el.closest('[data-set-cancel]')) { st.editing = null; st.paying = null; st.msg = null; ctx.rerender(); return true; }
      const pay = el.closest('[data-set-pay]');
      if (pay) { st.paying = Number(pay.dataset.setPay); st.editing = null; st.msg = null; ctx.rerender(); return true; }
      const del = el.closest('[data-set-del]');
      if (del) {
        if (!window.confirm(trRu('Удалить сервис? Записанные оплаты останутся во «Финансах».'))) return true;
        act(() => api('/settings/service/delete', { body: { id: Number(del.dataset.setDel) } }), trRu('Сервис удалён.')).then((ok) => { if (ok) st.editing = null; return reloadAll(); });
        return true;
      }
      const payDel = el.closest('[data-set-paydel]');
      if (payDel) {
        if (!window.confirm(trRu('Удалить запись об оплате? Она пропадёт и из «Финансов».'))) return true;
        act(() => api('/settings/payment/delete', { body: { id: Number(payDel.dataset.setPaydel) } }), trRu('Оплата удалена.')).then(reloadAll);
        return true;
      }
      if (el.closest('[data-set-templates]')) {
        const missing = TEMPLATES.filter((t) => !st.data.services.some((s) => s.name.toLowerCase() === t.name.toLowerCase()));
        act(async () => { for (const t of missing) await api('/settings/service', { body: t }); }, `${trRu('Добавлено:')} ${missing.length}. ${trRu('Заполните суммы, даты и как платить.')}`).then(reloadAll);
        return true;
      }
      if (el.closest('[data-set-check]')) {
        st.checking = true;
        ctx.rerender();
        api('/settings/domains/check', { body: {} }).then((r) => { st.data.domains = r.domains; }).catch(() => null)
          .finally(() => { st.checking = false; ctx.rerender(); });
        return true;
      }
      const go = el.closest('[data-set-go]');
      if (go) { document.getElementById(go.dataset.setGo)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return true; }
      if (el.closest('[data-set-disc-staff]')) { saveDisc({ tgUseStaff: true }, trRu('Запросы на скидки — в рабочую группу Telegram.')); return true; }
      if (el.closest('[data-set-disc-tglink]')) { saveDisc({ tgLink: true }, null); return true; }
      if (el.matches('[data-set-copy]')) { el.select(); return true; }
      if (el.closest('[data-set-disc-unbind]')) {
        if (window.confirm(trRu('Отвязать группу Telegram для скидок?'))) saveDisc({ tgUnbind: true }, trRu('Группа Telegram для скидок отвязана.'));
        return true;
      }
      if (el.closest('[data-set-wabot-logout]')) {
        if (window.confirm(trRu('Отвязать номер компании от бота? Бот перестанет отвечать клиентам, пока номер не привяжут снова.'))) linkAction('/wabot/logout', {}, trRu('Номер отвязан.'));
        return true;
      }
      if (el.closest('[data-set-wa-logout]')) {
        if (window.confirm(trRu('Отвязать номер наблюдателя? Журнал перестанет пополняться, пока номер не привяжут снова.'))) linkAction('/wa/logout', {}, trRu('Номер наблюдателя отвязан.'));
        return true;
      }
      return false;
    }

    async function linkAction(path, body, okText) {
      await act(() => api(path, { body }), okText, 'linkMsg');
      const [wabot, wa] = await Promise.all([api('/wabot').catch(() => st.wabot), api('/wa').catch(() => st.wa)]);
      st.wabot = wabot;
      st.wa = wa;
      ctx.rerender();
    }

    function onSubmit(event) {
      const form = event.target;
      if (!form.closest?.('.set')) return false;
      event.preventDefault();
      const f = new FormData(form);
      if (form.matches('[data-set-kb-form]')) { if (!st.busy) saveKb(form); return true; }
      if (form.matches('[data-set-delivery]')) {
        if (st.busy) return true;
        st.busy = true;
        api('/kb/delivery', { body: { price: Number(form.elements.price.value), overtime: Number(form.elements.overtime.value), early: Number(form.elements.early.value) } })
          .then((r) => {
            st.kb = r;
            const kbNote = r.kbMissing ? trRu('Старую цену в базе знаний не нашёл — проверьте пункт о доставке сами.') : r.kbUpdated ? `${trRu('Пунктов базы знаний поправлено:')} ${r.kbUpdated}.` : '';
            st.delMsg = { kind: r.kbMissing ? 'error' : 'ok', text: `${trRu('Сохранено. Боты берут новую цену сразу, сайт — в течение пары минут.')}${kbNote ? ` ${kbNote}` : ''}` };
          })
          .catch((err) => { st.delMsg = { kind: 'error', text: errText(err) }; })
          .finally(() => { st.busy = false; ctx.rerender(); });
        return true;
      }
      if (form.matches('[data-set-sitecontacts]')) {
        const body = readSite(form);
        act(() => api('/site-contacts/save', { body }), trRu('Сохранено. На сайте — в течение минуты.'), 'siteMsg').then(async (ok) => {
          // Ошибка — форма остаётся с тем, что ввели; сохранили — показываем, что теперь на сайте
          if (!ok) { showSiteMsg(); return; }
          st.site = await api('/site-contacts').catch(() => st.site);
          ctx.rerender();
        });
        return true;
      }
      if (form.matches('[data-set-service]')) {
        const id = form.dataset.setService ? Number(form.dataset.setService) : null;
        const body = {
          id, name: f.get('name'), kind: f.get('kind'), cost: f.get('cost'), currency: f.get('currency'), period: f.get('period'),
          nextDate: f.get('nextDate') || null, responsible: f.get('responsible'), howToPay: f.get('howToPay'), url: f.get('url'),
          domain: f.get('domain'), note: f.get('note'), autoRenew: f.get('autoRenew') === 'on', active: f.get('active') === 'on'
        };
        act(() => api('/settings/service', { body }), id ? trRu('Сохранено.') : trRu('Сервис добавлен.')).then((ok) => { if (ok) st.editing = null; return ok ? reloadAll() : ctx.rerender(); });
        return true;
      }
      if (form.matches('[data-set-paid]')) {
        const body = { id: Number(form.dataset.setPaid), amount: f.get('amount'), currency: f.get('currency'), paidOn: f.get('paidOn'), note: f.get('note') };
        act(() => api('/settings/service/paid', { body }), trRu('Оплата записана, дата следующей оплаты перенесена.')).then((ok) => { if (ok) st.paying = null; return ok ? reloadAll() : ctx.rerender(); });
        return true;
      }
      if (form.matches('[data-set-look]')) {
        const changed = [...form.querySelectorAll('select')].filter((s) => s.value !== s.dataset.was);
        act(async () => {
          for (const s of changed) st.look = await api('/prefs/staff', { body: { email: s.name, [s.dataset.pref]: s.value } });
          // Себе поменял — сразу на экране
          ctx.refreshMe?.();
        }, trRu('Сохранено.')).then(() => ctx.rerender());
        return true;
      }
      if (form.matches('[data-set-checkout]')) {
        act(async () => { const r = await api('/settings/checkout', { body: { time: form.elements.time.value } }); st.data.checkout = r.checkout; }, trRu('Сохранено.')).then(() => ctx.rerender());
        return true;
      }
      if (form.matches('[data-set-cats]')) {
        if (st.busy) return true;
        const rows = readCats(form);
        st.catRows = rows;
        act(async () => {
          const r = await api('/pay-categories/save', { body: { list: catsBody(rows) } });
          st.cats = r;
          st.catRows = null;
          return r;
        }, (r) => (r.trError ? `${trRu('Сохранено.')} ${r.trError === 'ai_off' ? trRu('ИИ выключен — где не было перевода, стоит русское название. Впишите EN и TH сами.') : trRu('ИИ не перевёл — где не было перевода, стоит русское название. Впишите EN и TH сами.')}`
          : trRu('Сохранено. В «＋ Операция» новый список — сразу.')), 'catsMsg').then(() => ctx.rerender());
        ctx.rerender();
        return true;
      }
      if (form.matches('[data-set-care]')) {
        const intervals = Object.fromEntries(['scooter', 'motorcycle', 'car'].map((type) => [type, { km: f.get(`${type}_km`), months: f.get(`${type}_months`) }]));
        act(async () => { const r = await api('/settings/care', { body: { intervals } }); st.care.intervals = r.intervals; }, trRu('Сохранено. Новый интервал — для следующих записей с маслом.'), 'careMsg').then(() => ctx.rerender());
        return true;
      }
      if (form.matches('[data-set-prep]')) {
        const e = form.elements;
        const prep = { on: e.on.checked, days: Number(e.days.value), types: ['scooter', 'motorcycle', 'car'].filter((type) => e[`t_${type}`]?.checked), text: e.text.value };
        act(async () => { const r = await api('/settings/care', { body: { prep } }); st.care.prep = r.prep; },
          () => (prep.on ? trRu('Сохранено. Заявки на подготовку появятся во вкладке «🔧 Сервис» в течение минуты.') : trRu('Сохранено. Подготовка к выдаче выключена.')), 'prepMsg').then(() => ctx.rerender());
        return true;
      }
      if (form.matches('[data-set-reports]')) {
        const e = form.elements;
        const body = { on: e.on.checked, time: e.time.value, weekly: e.weekly.checked, weeklyTime: e.weeklyTime.value, group: e.group.checked, ai: e.ai.checked,
          to: [...form.querySelectorAll('input[name="to"]:checked')].map((x) => Number(x.value)) };
        act(async () => { st.reports = await api('/settings/reports', { body }); }, () => (body.on ? trRu('Сохранено. Следующий отчёт придёт по расписанию.') : trRu('Сохранено. Отчёты выключены.')), 'repMsg').then(() => ctx.rerender());
        return true;
      }
      if (form.matches('[data-set-tasks]')) {
        const body = { dm: form.elements.dm.checked, tg: form.elements.tg.checked, wa: form.elements.wa.checked };
        act(async () => { st.tasks = await api('/settings/tasks', { body }); }, trRu('Сохранено.')).then(() => ctx.rerender());
        return true;
      }
      if (form.matches('[data-set-guard]')) {
        const e = form.elements;
        const settings = { on: e.on.checked, patterns: e.patterns.checked, ai: e.ai.checked };
        for (const k of ['perMinute', 'perHour', 'perDay', 'repeats', 'maxChars']) settings[k] = Number(e[k].value);
        act(async () => { st.guard = await api('/bots/guard', { body: { settings } }); }, () => (settings.on ? trRu('Сохранено. Охранник включён.') : trRu('Сохранено. Охранник выключен — бот отвечает всем, кроме заблокированных.')), 'guardMsg')
          .then(() => ctx.rerender());
        return true;
      }
      if (form.matches('[data-set-aibot]')) {
        const bot = form.dataset.setAibot;
        const body = { bot, on: form.elements.on.checked, model: f.get('model'), budgetUsd: f.get('budgetUsd') };
        if (form.elements.effort) body.effort = f.get('effort');
        if (form.elements.steps) body.steps = Number(f.get('steps'));
        st.aiBotMsg = { ...(st.aiBotMsg || {}), [bot]: null };
        act(async () => { const r = await api('/settings/ai/bot', { body }); st.data.ai.bots = r.bots; }, trRu('Сохранено.'), 'aiBotLast')
          .then(() => { st.aiBotMsg = { ...(st.aiBotMsg || {}), [bot]: st.aiBotLast }; ctx.rerender(); });
        return true;
      }
      if (form.matches('[data-set-ai]')) {
        act(async () => { const r = await api('/settings/ai', { body: { model: f.get('model'), limitUsd: f.get('limitUsd') } }); Object.assign(st.data.ai, r.ai); }, trRu('Сохранено.'))
          .then(() => ctx.rerender());
        return true;
      }
      if (form.matches('[data-set-disc-join]')) {
        saveDisc({ waInvite: f.get('invite') }, (r) => `${trRu('Бот в группе')} «${r.joined?.subject || 'WhatsApp'}» — ${trRu('запросы на скидки пойдут туда.')}`);
        return true;
      }
      if (form.matches('[data-set-disc]')) {
        const body = { approvePct: f.get('approvePct'), notifyPct: f.get('notifyPct'), channels: f.get('channels') || 'tg', reasons: f.get('reasons') };
        if (form.elements.waGroup) body.waGroup = f.get('waGroup') || null;
        saveDisc(body, trRu('Сохранено.'));
        return true;
      }
      if (form.matches('[data-set-wabot-mode]')) {
        const mode = f.get('mode');
        linkAction('/wabot/settings', { mode, testNumbers: f.get('testNumbers') || '' },
          mode === 'on' ? trRu('Бот отвечает всем клиентам.') : mode === 'test' ? trRu('Бот отвечает только тестовым номерам.') : trRu('Бот никому не отвечает.'));
        return true;
      }
      if (form.matches('[data-set-wabot-group]')) {
        const telegramCopy = f.get('telegramCopy') === 'on';
        api('/wabot/settings', { body: { telegramCopy } }).catch(() => null)
          .then(() => linkAction('/wabot/config', { groupId: f.get('groupId') },
            f.get('groupId') ? `${trRu('Заявки будут приходить в эту группу')}${telegramCopy ? trRu(' и копией в Telegram') : ''}.` : trRu('Заявки в WhatsApp-группу не приходят — только в Telegram.')));
        return true;
      }
      if (form.matches('[data-set-wabot-money]')) {
        const group = f.get('financeGroup') || null;
        linkAction('/wabot/settings', { financeGroup: group }, group ? trRu('Деньги из портала будут приходить в эту группу.') : trRu('Деньги из портала пишем в рабочую группу, как раньше.'));
        return true;
      }
      if (form.matches('[data-set-wabot-events]')) {
        const group = f.get('eventsGroup') || null;
        linkAction('/wabot/settings', { eventsGroup: group }, group ? trRu('События парка будут приходить в эту группу.') : trRu('События парка в группу не пишем.'));
        return true;
      }
      if (form.matches('[data-set-wabot-pair]')) { linkAction('/wabot/pair', { phone: f.get('phone') }); return true; }
      if (form.matches('[data-set-wa-group]')) { linkAction('/wa/config', { groupId: f.get('groupId') }, trRu('Наблюдатель читает эту группу.')); return true; }
      if (form.matches('[data-set-wa-fingroup]')) {
        const id = f.get('financeGroupId') || '';
        linkAction('/wa/config', { financeGroupId: id }, id ? trRu('Отчёты бухгалтера из этой группы будут сверяться с «Финансами».') : trRu('Группу бухгалтера не читаем.'));
        return true;
      }
      if (form.matches('[data-set-wa-pair]')) { linkAction('/wa/pair', { phone: f.get('phone') }); return true; }
      if (form.matches('[data-set-finsheet]')) {
        act(() => api('/settings/fin-sheet', { body: { link: f.get('link') || '' } }).then((r) => { st.finSheet = r; return r; }),
          (r) => (r.id ? trRu('Таблица сохранена. Нажмите «Проверить запись».') : trRu('Запись в Google-таблицу выключена.')), 'finMsg').then(() => ctx.rerender());
        return true;
      }
      return false;
    }

    return { load, render, onClick, onSubmit, tick, canRefresh, show: (view) => { if (view) st.view = view; } };
  }

  window.STAFF_SETTINGS = { create };
})();
