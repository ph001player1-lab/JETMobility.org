window.createBotPortal = function ({ api, esc, can, currentTab, user, openTab }) {
  const E = (v) => esc(String(v ?? '')),
    time = (n) =>
      new Date(n).toLocaleString('ru-RU', {
        timeZone: 'Asia/Bangkok',
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }),
    info = (s = '') => `<p class="bot-muted">${E(s)}</p>`;
  const btn = (id, label, val = '') =>
    `<button type="button" class="btn btn--small" data-bot="${id}" data-value="${E(val)}">${E(label)}</button>`;
  const input = (key, label, value = '', type = 'text') =>
    `<label>${E(label)}<input name="${key}" type="${type}" value="${E(value ?? '')}"></label>`;
  const area = (key, label, value = '') =>
    `<label>${E(label)}<textarea name="${key}" rows="3">${E(value)}</textarea></label>`;
  const roleName = {
    connection: 'Подключения',
    staff: 'Помощник портала',
    finance: 'Финансовая сверка',
    client: 'Менеджер аренды',
  };
  const status = {
    sending: 'Отправляется',
    sent: 'Отправлено',
    failed: 'Ошибка',
    uncertain: 'Доставка не подтверждена',
    reviewed: 'Проверено',
  };
  let recording = null,
    recordedFile = null;
  function stopRecording() {
    if (recording?.state === 'recording') recording.stop();
  }
  let page = 'overview',
    version = 0,
    selectedRole = '',
    search = '',
    filters = new URLSearchParams(),
    helperThread = null,
    requestId = null,
    refresh = null;
  function modal(title) {
    clearInterval(refresh);
    stopRecording();
    recordedFile = null;
    document.querySelector('#bot-dialog')?.remove();
    const d = document.createElement('dialog');
    d.id = 'bot-dialog';
    d.className = 'bot-panel';
    d.innerHTML = `<header><h2>${E(title)}</h2><button type="button" data-close-bot aria-label="Закрыть">×</button></header><div class="bot-content"></div><p class="bot-error" role="alert"></p>`;
    document.body.append(d);
    d.showModal();
    d.querySelector('[data-close-bot]').onclick = () => d.close();
    d.onclose = () => {
      stopRecording();
      clearInterval(refresh);
      d.remove();
    };
    return d;
  }
  function showError(err) {
    const msg = {
      take_chat_first: 'Сначала возьмите разговор.',
      already_taken: 'Разговор уже ведёт другой менеджер.',
      ai_limit: 'Достигнут месячный лимит ИИ.',
      ai_busy: 'ИИ занят. Попробуйте позже.',
      ai_unreachable: 'Нет связи с Anthropic.',
      speech_model_unavailable:
        'Не удалось загрузить модель распознавания речи. Обратитесь к администратору.',
      ai_no_key: 'Ключ Anthropic ещё не подключён.',
      bad_deadline: 'Укажите будущую дату и время.',
    };
    const box = document.querySelector('#bot-dialog .bot-error') || document.querySelector('#bot-error');
    if (box) box.textContent = msg[err.code] || err.message;
  }
  function issues(rows) {
    return rows.length
      ? rows
          .map(
            (i) =>
              `<div class="bot-row"><strong>${E(i.title)}</strong><span>${i.request ? '№' + Number(i.request) : ''} ${E(i.owner || '')}</span>${i.thread ? btn('chat', 'Открыть', i.thread) : i.request ? btn(i.conversation === false ? 'goto-request' : 'request', 'К заявке', i.request) : btn('reports', 'Отчёты')}</div>`,
          )
          .join('')
      : info('Сейчас всё в срок.');
  }
  const flags = {
    telegram: 'ИИ в Telegram',
    whatsapp: 'ИИ в WhatsApp API',
    wabot: 'ИИ в WhatsApp компании',
    monitor: 'Отправлять предупреждения',
    notifyOwner: 'Информировать владельца при эскалации',
  };
  const limits = {
    visitLead: 'Напомнить о встрече за, мин',
    retentionDays: 'Хранение вложений, дней',
    workStart: 'Начало рабочего дня (Бангкок)',
    workEnd: 'Конец рабочего дня (Бангкок)',
    newWarn: 'Новая заявка: предупредить, мин',
    newLate: 'Новая заявка: эскалация, мин',
    replyWarn: 'Ожидание ответа, мин',
    replyLate: 'Эскалация ответа, мин',
    actionWarn: 'До срока действия, мин',
    actionLate: 'Эскалация после срока, мин',
    urgent: 'Помощь на дороге, мин',
    reportHour: 'Час финансового отчёта (Бангкок)',
    tolerance: 'Допустимая разница, ฿',
  };
  function settingsForm(data) {
    const s = data.settings;
    return `<form id="bot-settings"><fieldset><legend>Каналы и уведомления</legend>${Object.entries(flags)
      .map(([k, l]) => `<label><input type="checkbox" name="${k}" ${s[k] ? 'checked' : ''}> ${l}</label>`)
      .join('')}</fieldset><fieldset><legend>Контроль сроков</legend>${Object.entries(limits)
      .map(([k, l]) => input(k, l, s[k], 'number'))
      .join(
        '',
      )}</fieldset>${input('financeGroup', 'ID финансовой группы WhatsApp', s.financeGroup)}${btn('groups', 'Выбрать группу наблюдателя')}${area('tone', 'Стиль общения с клиентами', s.tone)}${area('help', 'Справка для сотрудников', s.help)}${btn('preview', 'Проверить стиль в тестовом диалоге')}${btn('save', 'Сохранить настройки')}<p role="status" class="bot-result"></p></form><h3>Изменения настроек</h3>${data.versions.map((v) => info(`${time(v.ts)} · ${v.editor}`)).join('')}`;
  }
  function events(rows, journal = false) {
    return rows
      .map((r) => {
        const m = JSON.parse(r.meta || '{}');
        return `<article class="bot-event"><header><strong>${E(r.label)}</strong><small>${E(time(r.ts))} ${E(status[r.status] || '')}</small></header><p>${E(r.body)}</p>${m.suggestion && !journal ? `<button type="button" class="btn btn--small" data-bot="suggestion" data-title="${E(m.suggestion)}" data-when="${E(m.localTime)}">Проверить срок</button>` : ''}${m.file ? `<a href="/api/staff/bots/file?id=${encodeURIComponent(m.file)}">Открыть вложение</a>` : ''}${m.ticket ? info('Тикет №' + m.ticket) : ''}${m.recipient ? info('Получатель: ' + m.recipient) : ''}${m.version ? info('Версия настроек ' + m.version) : ''}${m.model ? info(`${m.model} · $${m.usd}`) : ''}${journal ? btn('chat', 'К диалогу', r.thread) : ''}</article>`;
      })
      .join('');
  }
  async function mount(view) {
    const rev = ++version;
    const nav = { overview: 'Обзор', threads: 'Диалоги', journal: 'Журнал', settings: 'Настройки' };
    view.innerHTML = `<section class="bot-center"><h2>Боты</h2><nav>${Object.entries(nav)
      .map(([k, l]) => btn('page', l, k))
      .join('')}</nav><p id="bot-error" role="alert"></p><div class="bot-body">Загрузка…</div></section>`;
    const slot = view.querySelector('.bot-body');
    try {
      if (page === 'threads') {
        slot.innerHTML = `<form id="bot-search">${input('q', 'Поиск по имени, телефону или сообщению', search)}<select name="role"><option value="">Все роли</option>${Object.entries(
          roleName,
        )
          .map(([k, l]) => `<option value="${k}" ${selectedRole === k ? 'selected' : ''}>${l}</option>`)
          .join(
            '',
          )}</select><select name="channel"><option value="">Все каналы</option>${['telegram', 'whatsapp', 'wabot', 'portal', 'observer'].map((k) => `<option ${filters.get('channel') === k ? 'selected' : ''}>${k}</option>`).join('')}</select><select name="mode"><option value="">Любой режим</option><option value="manual" ${filters.get('mode') === 'manual' ? 'selected' : ''}>Ведёт сотрудник</option><option value="auto" ${filters.get('mode') === 'auto' ? 'selected' : ''}>Отвечает бот</option></select>${input('from', 'Обновлён с', filters.get('from'), 'date')}${input('to', 'По', filters.get('to'), 'date')}<button class="btn">Найти</button></form><section class="bot-list"></section>`;
        const form = slot.querySelector('form');
        form.onsubmit = (e) => {
          e.preventDefault();
          search = form.q.value;
          selectedRole = form.elements.role.value;
          filters = new URLSearchParams(new FormData(form));
          mount(view);
        };
        const rows = await api('/bots/threads?' + filters);
        if (rev !== version) return;
        slot.querySelector('.bot-list').innerHTML = threadRows(rows);
      } else if (page === 'journal') {
        const rows = await api('/bots/journal');
        slot.innerHTML =
          btn('files', 'Только вложения') +
          `<section class="bot-log">${events(rows, true)}</section>` +
          (rows.length === 100 ? btn('more-log', 'Ранее', rows.at(-1).id) : '');
      } else {
        const d = await api('/bots/overview');
        if (rev !== version) return;
        if (page === 'settings') slot.innerHTML = settingsForm(d);
        else
          slot.innerHTML = `${Object.entries(roleName)
            .filter(([k]) => k !== 'connection')
            .map(([k, l]) => {
              const r = d.counts.find((x) => x.role === k);
              return info(l + ' · диалогов сегодня: ' + (r?.chats || 0));
            })
            .join(
              '',
            )}<h3>Требуют внимания</h3>${issues(d.issues)}<h3>Подключения</h3>${info(`Telegram: ${d.telegram || 'не подтверждено'} · WhatsApp компании: ${d.wa.connected ? 'на связи' : 'нет связи'} · Наблюдатель: ${d.observer.connected ? 'на связи' : 'нет связи'}`)}${info(`WhatsApp API: ${d.kapso.lastInboundAt ? time(d.kapso.lastInboundAt) : 'входящих ещё нет'} · Anthropic: ${d.ai ? 'ключ настроен' : 'ключ отсутствует'}`)}${btn('reports', 'Сверки бухгалтера')}<h3>Использование ИИ за месяц</h3>${d.usage.map((u) => info(`${u.purpose} · запросов ${u.n} · $${u.usd}`)).join('') || info('Пока нет запросов.')}`;
      }
    } catch (err) {
      showError(err);
    }
  }
  function threadRows(rows) {
    return (
      rows
        .map(
          (t) =>
            `<div class="bot-row"><strong>${E(t.name || t.address)}</strong><span>${E(roleName[t.role])} · ${E(t.channel)} · ${E(time(t.updated))}</span>${btn('chat', 'Открыть', t.id)}</div>`,
        )
        .join('') + (rows.length === 100 ? btn('more-threads', 'Ещё', rows.at(-1).id) : '') ||
      info('Диалогов пока нет.')
    );
  }
  async function chat(id, request = false) {
    const d = modal('Переписка'),
      url = '/bots/thread?' + (request ? 'request=' : 'id=') + Number(id),
      body = d.querySelector('.bot-content');
    let data = await api(url);
    if (!d.open) return;
    requestId = request ? Number(id) : null;
    const draw = () => {
      const t = data.thread;
      d.dataset.thread = t.id;
      body.innerHTML = `<h3>${E(t.name || t.address)} · ${E(t.channel)}</h3>${info(t.role === 'client' ? (t.manager ? 'Ведёт ' + t.manager_name : 'Отвечает бот') : roleName[t.role])}<section class="bot-history">${data.history.length === 100 ? btn('older', 'Ранее', data.history[0].id) : ''}${events(data.history)}</section>`;
      if (data.admin)
        for (const err of data.history.filter((e) => ['failed', 'uncertain'].includes(e.status))) {
          body.insertAdjacentHTML('beforeend', btn('review', 'Отметить проверенной: ' + err.label, err.id));
        }
      if (t.role !== 'client') return;
      body.insertAdjacentHTML(
        'beforeend',
        `<p>${data.requests.map((r) => btn('goto-request', 'Заявка №' + r.id, r.id)).join('')}</p>
        ${data.mine ? btn('return', 'Вернуть боту') : !t.manager || t.manager === 'external' || data.admin ? btn('take', 'Взять разговор') : ''}
        ${data.admin ? btn('assign', 'Назначить сотрудника') : ''}
        ${data.mine ? info('Подпись клиенту: ' + (t.manager_name === 'Менеджер' ? 'Менеджер' : t.manager_name + ', менеджер')) : ''}${area('message', 'Сообщение')}${data.mine ? btn('send', 'Ответить клиенту') : ''}${btn('note', 'Внутренняя заметка')}
        <h3>Запланированные действия</h3>${data.actions.map((a) => `<p>${E(a.title)} · ${E(time(a.due))} · ${E(a.owner)} ${a.status === 'open' ? btn('finish', 'Выполнено', a.id) + btn('reschedule', 'Перенести', a.id) : E(a.status)}</p>`).join('')}
        ${input('due', 'Срок по Бангкоку', '', 'datetime-local')}${input('task', 'Что сделать')}${input('reminder', 'Текст напоминания клиенту (по желанию)')}${btn('schedule', 'Запланировать')}${data.requests.some((r) => !r.archived_at) ? `<h3>Выдача или доставка</h3>${data.visits.map((v) => info('№' + v.request + ' · ' + time(v.at) + ' · ' + v.place)).join('')}${input('place', 'Адрес или офис')}<select name="visitKind"><option value="office">Встреча в офисе</option><option value="delivery">Доставка</option></select>${btn('visit', 'Подтвердить место и срок')}${btn('cancelVisit', 'Отменить встречу')}` : ''}`,
      );
      const list = body.querySelector('.bot-history');
      const section = document.createElement('aside');
      section.className = 'bot-details';
      const actions = Array.from(body.children).filter(
        (el) => el.tagName === 'H3' && el.textContent === 'Запланированные действия',
      )[0];
      if (actions) {
        while (actions.nextSibling) section.append(actions.nextSibling);
        section.prepend(actions);
        body.append(section);
      }
      list.scrollTop = list.scrollHeight;
    };
    draw();
    if (data.thread.role === 'client') {
      d.classList.add('bot-workspace');
      const nearby = await api('/bots/conversations');
      const side = document.createElement('aside');
      side.className = 'bot-nearby';
      side.innerHTML =
        '<h3>Переписки</h3>' +
        nearby
          .slice(0, 20)
          .map((t) => btn('chat', t.name || t.address, t.id))
          .join('');
      if (!d.open) return;
      d.insertBefore(side, body);
    }
    refresh = setInterval(async () => {
      if (!d.open || document.hidden || d.dataset.busy) return;
      try {
        const next = await api(url);
        if (!d.open || d.dataset.busy || !body.querySelector('.bot-history')) return;
        if (next.thread.epoch !== data.thread.epoch) {
          data = next;
          draw();
          return;
        }
        const fresh = next.history.filter((e) => e.id > (data.history.at(-1)?.id || 0));
        body.querySelector('.bot-history').insertAdjacentHTML('beforeend', events(fresh));
        data = next;
      } catch (err) {
        showError(err);
      }
    }, 8000);
  }
  async function helper() {
    const d = modal('Помощник портала'),
      tab = currentTab();
    const body = d.querySelector('.bot-content');
    body.innerHTML = `<section class="bot-history"></section>${area('question', 'Ваш вопрос')}<label>Фото, голос или видео (до 12 МБ)<input type="file" name="file" accept="image/jpeg,image/png,image/webp,audio/*,video/*"></label>${typeof MediaRecorder !== 'undefined' && navigator.mediaDevices ? btn('record', 'Записать голосовое') : ''}${btn('ask', 'Спросить')}${btn('new-help', 'Новое обращение')}<div class="bot-draft"></div>`;
    if (helperThread) {
      const data = await api('/bots/thread?id=' + helperThread);
      body.querySelector('.bot-history').innerHTML = events(data.history);
      const last = data.history.filter((e) => e.author === 'ai').at(-1);
      if (last) draft(d, last.id, JSON.parse(last.meta));
    }
    d.dataset.tab = tab;
  }
  function draft(d, id, m) {
    d.querySelector('.bot-draft').innerHTML =
      ['bug', 'idea'].includes(m.kind) && !m.ticket
        ? area('draft', 'Черновик тикета', m.draft) + btn('ticket', 'Создать тикет', id)
        : '';
  }
  async function click(e) {
    const b = e.target.closest('[data-bot]');
    if (!b) return;
    e.preventDefault();
    const op = b.dataset.bot,
      val = b.dataset.value,
      d = b.closest('dialog');
    if (b.disabled || d?.dataset.busy) return;
    b.disabled = true;
    if (d) d.dataset.busy = '1';
    const value = (name) => d?.querySelector(`[name="${name}"]`)?.value.trim();
    try {
      if (op === 'chat' || op === 'request') return await chat(val, op === 'request');
      if (op === 'goto-request') {
        d?.close();
        openTab('requests');
        setTimeout(
          () => document.querySelector(`[data-request-card="${Number(val)}"]`)?.scrollIntoView(),
          50,
        );
        return;
      }
      if (op === 'helper' || op === 'new-help') {
        if (op === 'new-help') helperThread = null;
        return await helper();
      }
      if (op === 'page') {
        page = val;
        return await mount(document.querySelector('#view'));
      }
      if (op === 'files' || op === 'more-log') {
        const rows = await api('/bots/journal?' + (op === 'files' ? 'files=1' : 'before=' + Number(val)));
        const list = document.querySelector('.bot-log');
        if (op === 'files') {
          list.innerHTML = events(rows, true);
          document.querySelector('[data-bot="more-log"]')?.remove();
        } else {
          list.insertAdjacentHTML('beforeend', events(rows, true));
          b.remove();
          if (rows.length === 100)
            list.insertAdjacentHTML('afterend', btn('more-log', 'Ранее', rows.at(-1).id));
        }
        return;
      }
      if (op === 'more-threads') {
        const rows = await api('/bots/threads?' + filters + '&before=' + Number(val));
        b.outerHTML = threadRows(rows);
        return;
      }
      if (op === 'older') {
        const data = await api('/bots/thread?id=' + Number(d.dataset.thread) + '&before=' + Number(val));
        b.outerHTML =
          (data.history.length === 100 ? btn('older', 'Ранее', data.history[0].id) : '') +
          events(data.history);
        return;
      }
      if (op === 'reports') {
        const month = d?.querySelector('[name=reportMonth]')?.value || '';
        const m = modal('Сверки бухгалтера'),
          data = await api('/bots/reconciliation?month=' + encodeURIComponent(month));
        m.querySelector('.bot-content').innerHTML =
          input('reportMonth', 'Месяц', data.summary.month, 'month') +
            btn('reports', 'Показать месяц') +
            info('Дней с отчётом: ' + data.summary.days + ' из ' + data.summary.expected) +
            data.summary.rows
              .map((r) =>
                info(
                  r.name +
                    ' за отчётные дни: ' +
                    (r.reported ?? '—') +
                    ' ฿ · разница ' +
                    (r.difference ?? '—'),
                ),
              )
              .join('') +
            data.reports
              .map(
                (r) =>
                  `<article><h3>${E(r.day || time(r.ts))} · ${E(r.state)}</h3>${info(r.body)}${r.hasImage ? `<a href="/api/staff/bots/report-image?id=${Number(r.seq)}">Исходное фото</a>` : ''}${(JSON.parse(r.result || '{}').rows || []).map((i) => info(`${i.name} · бухгалтер ${i.reported ?? '—'} · портал ${i.portal ?? '—'} · разница ${i.difference ?? '—'} · ${i.status}`)).join('')}</article>`,
              )
              .join('') || info('Отчётов пока нет.');
        return;
      }
      if (op === 'conversations') {
        const m = modal('Переписки с клиентами');
        m.querySelector('.bot-content').innerHTML = threadRows(await api('/bots/conversations')).replace(
          'data-bot="more-threads"',
          'data-bot="more-conversations"',
        );
        return;
      }
      if (op === 'more-conversations') {
        b.outerHTML = threadRows(await api('/bots/conversations?before=' + Number(val))).replace(
          'data-bot="more-threads"',
          'data-bot="more-conversations"',
        );
        return;
      }
      if (op === 'inbox') {
        const m = modal('Требуют внимания');
        m.querySelector('.bot-content').innerHTML = issues((await api('/bots/inbox')).issues);
        return;
      }
      if (op === 'groups') {
        const r = await api('/bots/groups'),
          form = document.querySelector('#bot-settings');
        const select = document.createElement('select');
        select.ariaLabel = 'Финансовая группа';
        select.add(new Option('Выберите финансовую группу', ''));
        for (const g of r.groups) select.add(new Option(g.subject || g.id, g.id));
        select.onchange = () => {
          form.elements.financeGroup.value = select.value;
        };
        b.replaceWith(select);
        return;
      }
      if (op === 'save' || op === 'preview') {
        const form = document.querySelector('#bot-settings');
        if (op === 'preview') {
          const text = prompt('Тестовый вопрос клиента');
          if (text)
            form.querySelector('.bot-result').textContent = (
              await api('/bots/preview', { body: { text, tone: form.tone.value } })
            ).reply;
          return;
        }
        const body = {};
        for (const k of Object.keys(flags)) body[k] = form.elements[k].checked;
        for (const k of Object.keys(limits)) body[k] = Number(form.elements[k].value);
        for (const k of ['financeGroup', 'tone', 'help']) body[k] = form.elements[k].value;
        await api('/bots/settings', { body });
        form.querySelector('.bot-result').textContent = 'Настройки сохранены';
        return;
      }
      if (op === 'record') {
        if (recording?.state === 'recording') {
          stopRecording();
          return;
        }
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!d.open) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        let recorder;
        try {
          recorder = new MediaRecorder(stream);
        } catch (err) {
          stream.getTracks().forEach((t) => t.stop());
          throw err;
        }
        recording = recorder;
        const parts = [];
        recorder.ondataavailable = (ev) => parts.push(ev.data);
        const limit = setTimeout(() => {
          if (recorder.state === 'recording') recorder.stop();
        }, 120000);
        recorder.onstop = () => {
          clearTimeout(limit);
          stream.getTracks().forEach((t) => t.stop());
          if (d.open) {
            recordedFile = new File(parts, 'Голосовое', { type: recorder.mimeType });
            b.textContent = 'Записать заново';
            d.querySelector('.bot-error').textContent = 'Запись готова. Нажмите «Спросить».';
          }
          if (recording === recorder) recording = null;
        };
        recorder.start();
        b.textContent = 'Завершить запись';
        return;
      }
      if (op === 'ask') {
        if (recording?.state === 'recording') throw Error('Сначала завершите запись');
        const file = d.querySelector('[name=file]').files[0] || recordedFile;
        let attachment;
        if (file) {
          if (file.size > 12 * 1024 * 1024) throw Error('Файл больше 12 МБ');
          const url = await new Promise((ok, no) => {
            const reader = new FileReader();
            reader.onload = () => ok(reader.result);
            reader.onerror = no;
            reader.readAsDataURL(file);
          });
          attachment = { mime: file.type.split(';')[0], name: file.name, data: url.split(',')[1] };
        }
        const result = await api('/bots/helper', {
          body: { thread: helperThread, tab: d.dataset.tab, text: value('question'), file: attachment },
        });
        helperThread = result.thread;
        return await helper();
      }
      if (op === 'review') {
        await api('/bots/act', {
          body: { op: 'review', event: Number(val), thread: Number(d.dataset.thread) },
        });
        return await chat(d.dataset.thread);
      }
      if (op === 'ticket') {
        const r = await api('/bots/act', {
          body: {
            op,
            thread: helperThread,
            event: Number(val),
            text: value('draft'),
            device: {
              type: matchMedia('(pointer: coarse)').matches ? 'phone' : 'computer',
              screen: screen.width + '×' + screen.height,
              lang: navigator.language.slice(0, 2),
            },
          },
        });
        d.querySelector('.bot-draft').innerHTML = info('Тикет №' + r.ticket + ' создан');
        return;
      }
      const body = { op, thread: Number(d.dataset.thread), request: requestId, text: value('message') };
      if (op === 'visit') {
        body.due = Date.parse(value('due') + ':00+07:00');
        body.place = value('place');
        body.kind = value('visitKind');
        body.reminder = value('reminder');
      }
      if (op === 'suggestion') {
        d.querySelector('[name=task]').value = b.dataset.title;
        d.querySelector('[name=due]').value = b.dataset.when || '';
        d.querySelector('[name=due]').focus();
        return;
      }
      if (op === 'schedule' || op === 'reschedule') {
        body.text = value('task') || '';
        body.due = Date.parse(value('due') + ':00+07:00');
        body.reminder = value('reminder');
        body.action = Number(val);
      }
      if (op === 'resolve') body.event = Number(val);
      if (op === 'finish') {
        body.text = 'Действие выполнено';
        body.action = Number(val);
      }
      if (op === 'assign') {
        body.to = prompt('Email сотрудника портала');
        if (!body.to) return;
      }
      await api('/bots/act', { body });
      return await chat(requestId || body.thread, Boolean(requestId));
    } catch (err) {
      showError(err);
    } finally {
      b.disabled = false;
      if (d) delete d.dataset.busy;
    }
  }
  document.addEventListener('click', click);
  return {
    mount,
    openLink: () => {
      const params = new URLSearchParams(location.search),
        id = Number(params.get('thread') || params.get('request'));
      if (params.has('card')) {
        openTab('requests');
        setTimeout(
          () =>
            document
              .querySelector('[data-request-card="' + Number(params.get('card')) + '"]')
              ?.scrollIntoView(),
          500,
        );
        return;
      }
      if (id > 0 && can('bots.operate')) chat(id, !params.has('thread')).catch(showError);
    },
    reset: () => {
      helperThread = null;
      clearInterval(refresh);
      document.querySelector('#bot-dialog')?.close();
    },
  };
};
