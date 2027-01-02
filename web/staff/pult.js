/*
 * «🧭 Пульт» — диспетчерский экран (решение владельца 01.01.2027): только владелец и админ.
 * Сверху — нужна ли помощь и модули: у каждого своя кнопка «Автопилот»; нет данных — кнопка не включается и видно, чего не хватает.
 * Ниже — радар с живым центром, кто пишет прямо сейчас, что нужно от человека, движение по заявкам и броням,
 * задания, курьеры, две недели вперёд и весь парк. Нажал на любой объект — карточка с вопросами и действиями (pultcard.js).
 * Считает сервер (/pult); экран обновляет себя сам раз в 15 секунд.
 */
(function () {
  'use strict';

  const EVERY_MS = 15000;
  const UNDO_S = 5;
  const MODULES = {
    pay: ['Оплата и бронь', 'Бот отправляет реквизиты, принимает чек и ставит бронь'],
    discount: ['Скидки', 'Бот узнаёт, какую скидку хотят, решаете вы одной кнопкой'],
    staff: ['Ответы сотрудникам и агентам', 'Что свободно, кому выдача, сколько взять'],
    alerts: ['Тревоги в Telegram', 'Красное сразу приходит вам в Telegram, с кнопками'],
    receipts: ['Расходы и деньги на руках', 'Бот записывает расход, спрашивает машину и работы, сверяет наличные с клиентом, видно, кто кому передал деньги'],
    contract: ['Договор PDF', 'После брони бот присылает договор, просит паспорт и права и проверяет их. Работает вместе с «Оплатой и бронью»'],
    couriers: ['Курьеры', 'Бот сам раздаёт задания лично и ждёт «ок»: молчат 30 минут – спрашивает запасного, потом зовёт вас. Клиента накануне спрашивает, привезёт он технику или забрать'],
    phone: ['Рабочий телефон', 'Бот отвечает на втором номере и в группах'],
    print: ['Печать договоров', 'Утром принтер печатает договоры на день']
  };
  const MISSING = {
    building: 'собираем', requisites: 'нужны реквизиты', telegram: 'привяжите Telegram: «Настройки» → «Отчёты»', phone: 'нужно подключить телефон', printer: 'нужно решить, как печатать', pdf: 'на сервере нет печати в PDF',
    whatsapp: 'нет связи с WhatsApp', ai: 'ИИ выключен', group: 'не выбрана группа', approve: 'ждёт вашего решения, как общаться'
  };
  const STEPS = ['на сайте', 'пишет боту', 'выбирает модель', 'место, допы, заявка', 'реквизиты отправлены', 'чек или бронь'];
  const STAGE = { new: 'новая заявка', work: 'в работе', booked: 'забронировано', confirmed: 'забронировано', rent: 'в аренде' };
  const ORDERS = [['license', 'Спроси про права'], ['place', 'Спроси, куда и когда'], ['other', 'Предложи другую модель'], ['discount', 'Спроси, какую скидку хочет'], ['thanks', 'Поблагодари и закончи']];
  const GROUPS = {
    fix: ['В сервисе', 'дойти и посмотреть глазами'], ask: ['Проверить, где стоят', 'возврат или выдача не записаны'], book: ['Стоят у нас, выдача сегодня или завтра', ''],
    free: ['Стоят у нас, свободны', ''], rent: ['У клиентов', '']
  };
  const SHORT = { fix: 'В сервисе', ask: 'Проверить', book: 'Скоро выдача', free: 'Свободны', rent: 'У клиентов' };
  const TYPES = { car: 'Машины', scooter: 'Скутеры', motorcycle: 'Мотоциклы' };
  const KINDS = { client: 'Клиенты', staff: 'Сотрудники', agent: 'Агенты' };
  const ICON = {
    promise: '<path d="M21 11.5a8.5 8.5 0 0 1-12.6 7.4L3 20.5l1.6-5.2A8.5 8.5 0 1 1 21 11.5z"/><path d="M12.5 7.5v4.5"/><path d="M12.5 15.4v.1"/>',
    courier: '<circle cx="6" cy="17" r="3"/><circle cx="18" cy="17" r="3"/><path d="M9 17h6l-3-8H8M14 5h3l1.5 9"/>',
    here: '<circle cx="12" cy="7" r="4"/><path d="M4 21c0-5 4-7 8-7s8 2 8 7"/>', late: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/>', tax: '<path d="M6 3h8l4 4v14H6zM9 12h6M9 16h6"/>',
    repair: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    // Самолёт садится — возврат, взлетает — выдача
    in: '<path d="M2 22h20"/><path class="f" d="M3.77 10.77 2 9l2-4.5 1.1.55c.55.28.9.84.9 1.45s.35 1.17.9 1.45L8 8.5l3-6 1.05.53a2 2 0 0 1 1.09 1.52l.72 5.4a2 2 0 0 0 1.09 1.52l4.4 2.2c.42.22.78.55 1.01.96l.6 1.03c.49.88-.06 1.98-1.06 2.1l-1.18.15c-.47.06-.95-.02-1.37-.24L4.29 11.15a2 2 0 0 1-.52-.38Z"/>',
    out: '<path d="M2 22h20"/><path class="f" d="M6.36 17.4 4 17l-2-4 1.1-.55a2 2 0 0 1 1.8 0l.17.1a2 2 0 0 0 1.8 0L8 12 5 6l.9-.45a2 2 0 0 1 2.09.2l4.02 3a2 2 0 0 0 2.1.2l4.19-2.06a2.41 2.41 0 0 1 1.73-.17L21 7a1.4 1.4 0 0 1 .87 1.99l-.38.76c-.23.46-.6.84-1.07 1.08L7.58 17.2a2 2 0 0 1-1.22.18Z"/>', trouble: '<path d="M12 3l10 18H2zM12 10v5M12 18v.5"/>'
  };
  const COLOUR = { here: 'var(--p-or)', courier: 'var(--p-red)', promise: 'var(--p-red)', late: 'var(--p-red)', tax: 'var(--p-red)', repair: 'var(--p-yel)', trouble: 'var(--p-red)' };
  const svg = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k] || ICON.late}</svg>`;
  const keep = {
    get(k, d) { try { return JSON.parse(localStorage.getItem(`jm_pult_${k}`)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(`jm_pult_${k}`, JSON.stringify(v)); } catch { /* память браузера закрыта */ } }
  };

  function create(ctx) {
    const { api, esc } = ctx;
    // Один переводчик на пульт, карточку и диспетчера (pultwords.js)
    const W = window.STAFF_PULT_WORDS;
    const tr = (text, vars) => W.tr(text, vars);
    /** Чужие слова остаются как есть, перевод — строкой ниже */
    const under = (text) => { const t = W.own(text); return t ? `<span class="pl-tr">${esc(t)}</span>` : ''; };
    const st = {
      d: null, asked: 0, okAt: 0, loading: false, msg: '', busy: '', drawn: {}, drift: 0, sel: null, talk: null, form: null, draft: {},
      off: new Set(keep.get('off', [])), view: keep.get('view', 'day'), moves: new Set(keep.get('moves', [])), leads: new Set(keep.get('leads', [])), order: null,
      phone: null, phoneAt: 0
    };
    // Карточка (dialog) тоже .pult: экран — только section
    const root = () => document.querySelector('section.pult');
    const now = () => Date.now() + st.drift;
    const two = (n) => String(n).padStart(2, '0');
    const hm = (ms) => { const d = new Date(ms + 7 * 3600000); return `${d.getUTCHours()}:${two(d.getUTCMinutes())}`; };
    const ago = (ms) => {
      const m = Math.max(0, Math.floor((now() - ms) / 60000));
      return m < 1 ? tr('сейчас') : m < 60 ? tr('{n} мин', { n: m }) : m < 2880 ? tr('{n} ч', { n: Math.floor(m / 60) }) : tr('{n} дн.', { n: Math.floor(m / 1440) });
    };
    const money = (n) => `${new Intl.NumberFormat('ru-RU').format(Math.round(n || 0))} ฿`;
    const lang = () => document.documentElement.lang || 'ru';
    const dateOf = (o) => new Date(Date.parse(`${st.d.day}T00:00:00Z`) + o * 86400000);
    const fmt = (o, opt) => new Intl.DateTimeFormat(lang(), { timeZone: 'UTC', ...opt }).format(dateOf(o));
    const day = (o) => (o === null || o === undefined ? tr('без даты') : o === 0 ? tr('сегодня') : o === 1 ? tr('завтра') : o === -1 ? tr('вчера') : fmt(o, { day: 'numeric', month: 'long' }));
    const car = (id) => st.d.fleet.find((v) => v.id === id);
    const full = (v) => `${v.model} ${v.plate}`;
    const BRAND = /^(Honda|Yamaha|Toyota|Haval|Hyundai|Kawasaki|Ford|Triumph|Ducati|Suzuki|Harley-Davidson|Royal Enfield|Mitsubishi) /;
    const short = (v) => `${v.model.replace(BRAND, '').replace(/ (4WD|1250|650|660|750|Expedition|Titanium|Corolla)\b/g, '')} ${v.plate}`;
    /** Ссылка на карточку объекта — в кнопку: v=12&d=in&o=0 */
    const ref = (o) => esc(new URLSearchParams(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== '')).toString());
    const btn = (attrs, text, cls = '') => `<button type="button" ${attrs}${cls ? ` class="${cls}"` : ''}>${esc(text)}</button>`;

    /* ------------------------------------------------------------ Состояние и модули */

    function stateBar() {
      const n = st.d.reds.length;
      const stopped = st.d.autopilot.stopped;
      const works = st.d.autopilot.working;
      const big = stopped ? tr('Автопилот остановлен') : n ? tr('Нужна ваша помощь: {n}', { n }) : tr('Всё спокойно');
      const small = stopped ? tr('Бот отвечает на вопросы, реквизиты и брони не отправляет') : works ? tr('На автопилоте модулей: {n}', { n: works }) : tr('Все модули в ручном режиме, никому сами не пишут');
      return `<div class="pl-state${n || stopped ? ' is-bad' : ''}"><div><b class="pl-big">${esc(big)}</b><small>${esc(small)}</small></div>
        <div><b class="pl-num">${st.d.decided}</b><small>${esc(tr('ваших решений за неделю'))}</small></div>
        ${btn('data-pl-stop', stopped ? tr('Продолжить работу') : tr('Остановить автопилот'), stopped ? 'pl-go' : 'pl-stop')}</div>`;
    }

    function modules() {
      const from = st.d.autopilot.expenseFrom || 0;
      return `<div class="pl-mods">${st.d.autopilot.modules.map((m) => {
        const [name, what] = MODULES[m.key] || [m.key, ''];
        const lack = m.missing.map((k) => tr(MISSING[k] || k)).join(', ');
        const state = m.working ? tr('автопилот') : m.on ? tr('остановлен') : m.missing.length ? lack : tr('ручной режим, готов к включению');
        const cls = m.working ? 'on' : m.missing.length ? 'wait' : 'man';
        return `<article class="pl-mod is-${cls}"><b>${esc(tr(name))}</b><p>${esc(tr(what))}</p><span class="pl-lamp">${esc(state)}</span>
          <div class="pl-modb"><button type="button" role="switch" aria-checked="${m.on}" data-pl-mod="${m.key}"${(!m.on && m.missing.length) || st.busy ? ' disabled' : ''} aria-label="${esc(`${tr('Автопилот')}: ${tr(name)}`)}"><i></i>${esc(tr('Автопилот'))}</button>
          ${m.key === 'pay' ? btn('data-pl-form="pay"', tr('Реквизиты')) : ''}${m.key === 'alerts' ? btn('data-pl-form="who"', tr('Кому')) : ''}${m.key === 'staff' ? btn('data-pl-form="people"', tr('Языки')) : ''}${m.key === 'receipts' ? btn('data-pl-form="from"', from ? tr('Пишу вам от {n} ฿', { n: from.toLocaleString('ru-RU') }) : tr('Пишу вам о каждом')) : ''}${m.key === 'phone' ? btn('data-pl-form="phone"', tr(m.missing.includes('phone') ? 'Подключить' : 'Телефон и группы'), m.missing.includes('phone') ? 'pl-go' : '') : ''}</div></article>`;
      }).join('')}</div>${form()}`;
    }

    /** Сотрудники: на каком языке с кем говорит бот, сколько писал сегодня, кто отказывается или не понимает */
    const LANG = { th: 'ไทย', en: 'English', ru: 'Русский' };
    const HOW = { set: 'выбран здесь', said: 'сам так сказал', auto: 'видно по переписке', default: 'ещё не знаем, спросим один раз' };
    function people() {
      const row = (p) => {
        const facts = [tr('сегодня {n}', { n: p.today }), p.no ? tr('отказов {n}', { n: p.no }) : '', p.unclear ? tr('не понял {n}', { n: p.unclear }) : ''].filter(Boolean).join(' · ');
        return `<article class="pl-man pl-lang${p.no + p.unclear > 2 ? ' is-off' : ''}"><b>${esc(p.name || tr('Имя не записано'))}<i>${esc(p.role)}</i></b>
          <div class="pl-seg">${Object.entries(LANG).map(([k, t]) => `<button type="button" data-pl-lang="${esc(p.key)}:${k}" aria-pressed="${p.lang === k}">${t}</button>`).join('')}</div>
          <small>${esc(tr(HOW[p.how] || ''))}</small><small>${esc(`${tr('Бот написал')}: ${facts}`)}</small></article>`;
      };
      return `<div class="pl-form"><h4>${esc(tr('На каком языке бот пишет сотрудникам'))}</h4><div class="pl-men">${st.d.autopilot.staff.map(row).join('') || `<p class="pl-dim">${esc(tr('У сотрудников в «Доступах» нет номеров WhatsApp.'))}</p>`}</div>
        <p class="pl-dim">${esc(tr('Первым бот пишет одному человеку не больше {n} раз в день, ночью молчит. Отказы и «не понял» – за неделю.', { n: st.d.autopilot.dayLimit }))}</p></div>`;
    }

    /** Рабочий телефон: код для привязки, связь и группы. Что решено о группе — видно сразу, указание правится тут же */
    const codeText = (code) => String(code).replace(/^(.{4})(.{4})$/, '$1-$2');
    /** Письмо тому, у кого рабочий телефон: по-английски, его читают все сотрудники */
    const codeLetter = (code) => `Hi! Please link the company system to the work phone now, it takes one minute.
1. On the work phone open WhatsApp: Settings (iPhone) or the ⋮ menu (Android), then Linked devices, then Link a device.
2. Tap "Link with phone number instead".
3. Enter this code: ${codeText(code)}. It works for about 3 minutes.
The system will appear in the list as Google Chrome (Mac OS). For now it only reads the chats on this phone and sends nothing.`;
    const GSTATE = { ask: 'ждёт вашего решения', new: 'бот пока читает', on: 'бот отвечает', off: 'бот молчит' };
    function phone() {
      const p = st.phone;
      if (!p) return `<div class="pl-form"><p class="pl-dim">${esc(tr('Загружаю…'))}</p></div>`;
      const steps = ['На рабочем телефоне откройте WhatsApp, затем «Настройки» или меню ⋮ → «Связанные устройства» → «Привязка устройства».', 'Наведите камеру на этот код.', 'Подождите минуту: телефон появится здесь сам.'];
      const left = p.code ? Math.max(0, (p.codeLeft ?? 0) - Math.round((Date.now() - st.phoneAt) / 1000)) : 0;
      const wait = !p.reachable ? 'Телефонный модуль ещё запускается. Подождите минуту.' : 'Код готовится…';
      const link = `<div class="pl-link"><div class="pl-qr">${p.qr ? `<img src="${esc(p.qr)}" alt="${esc(tr('Код для привязки телефона'))}">` : `<p>${esc(tr(wait))}</p>`}</div>
        <div><ol>${steps.map((s) => `<li>${esc(tr(s))}</li>`).join('')}</ol>
          <p>${esc(tr('Нужен рабочий телефон, на который пишут клиенты и сотрудники, а не номер бота. Сначала бот только читает и запоминает. Отвечать начнёт, когда вы включите «Автопилот».'))}</p>
          ${p.code ? `<p>${esc(tr('Введите этот код на телефоне: «Связать по номеру телефона»'))}</p>${p.codeTail ? `<p>${esc(tr('Код подходит только к номеру, который кончается на {t}', { t: p.codeTail }))}</p>` : ''}<b class="pl-code">${esc(codeText(p.code))}</b>
          <p>${esc(left ? tr('Код действует ещё {t}', { t: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` }) : tr('Код закончился, сейчас появится поле для нового'))}</p>
          <p>${esc(tr('Телефон у сотрудника? Отправьте ему этот текст:'))}</p><textarea class="pl-letter" readonly rows="8" aria-label="${esc(tr('Текст для сотрудника'))}">${esc(codeLetter(p.code))}</textarea>
          <p>${btn('data-pl-copy', st.copied ? tr('Скопировано') : tr('Скопировать текст'))}</p>`
    : `<form class="pl-own" data-pl-pair data-nodraft><input name="phone" inputmode="tel" autocomplete="off" placeholder="${esc(tr('Без камеры: номер телефона с кодом страны'))}" aria-label="${esc(tr('Номер рабочего телефона'))}"><button type="submit"${p.qr ? '' : ' disabled'}>${esc(tr('Получить код'))}</button></form>`}</div></div>`;
      const on = st.d.autopilot.modules.find((m) => m.key === 'phone')?.working;
      const why = !p.linked && p.unlink ? `<p class="is-bad">${esc(tr('Отвязался {d}', { d: `${String(p.unlink.at).slice(0, 10).split('-').reverse().slice(0, 2).join('.')} ${hm(Date.parse(p.unlink.at))}` }))}. ${esc(tr(p.unlink.why))}</p>` : '';
      const line = p.linked ? `<div class="pl-link is-on"><div><b>${esc(p.me?.name || tr('Рабочий телефон'))} …${esc(p.me?.tail || '')}</b> <span class="${p.connected ? 'is-ok' : 'is-bad'}">${esc(tr(p.connected ? 'на связи' : 'нет связи'))}</span>
          <p>${esc(tr(on ? 'Бот отвечает. Если сегодня в разговоре писал человек, бот сам не вмешивается: через 20 минут спросит, ответить ли ему.' : 'Бот читает и запоминает, никому не пишет. Отвечать начнёт, когда вы включите «Автопилот».'))}</p>
          ${p.saved?.messages ? `<p>${esc(tr('Прочитано сообщений: {n}, чатов: {c}, самое раннее {d}', { n: p.saved.messages, c: p.saved.chats, d: String(p.saved.since).slice(0, 10).split('-').reverse().join('.') }))}</p>` : ''}</div>
          ${btn('data-pl-unlink', tr('Отвязать'))}</div>` : `${why}${link}`;
      const group = (g) => `<form class="pl-group is-${g.state}" data-pl-group="${esc(g.id)}" data-nodraft><div><b>${esc(g.subject || tr('Без названия'))}</b><span class="pl-dim">${esc([g.size ? tr('людей: {n}', { n: g.size }) : '', tr(GSTATE[g.state])].filter(Boolean).join(', '))}</span></div>
          ${g.about ? `<p>${esc(g.about)}</p>` : ''}
          <label>${esc(tr('Как отвечать'))}<textarea name="rule" maxlength="600" rows="2">${esc(g.rule)}</textarea></label>
          <div class="pl-seg"><button type="button" data-pl-gset="on" aria-pressed="${g.state === 'on'}">${esc(tr('Отвечать'))}</button><button type="button" data-pl-gset="off" aria-pressed="${g.state === 'off'}">${esc(tr('Молчать'))}</button><button type="submit">${esc(tr('Сохранить указание'))}</button></div></form>`;
      return `<div class="pl-form"><h4>${esc(tr('Рабочий телефон'))}</h4>${line}${p.linked && p.groups.length ? `<h4>${esc(tr('Группы на этом телефоне'))}: ${p.groups.length}</h4><div class="pl-groups">${p.groups.map(group).join('')}</div>` : ''}
        ${p.linked && p.own ? `<p class="pl-dim">${esc(tr('Группы, где уже есть номер бота, этот телефон не трогает: {n}.', { n: p.own }))}</p>` : ''}</div>`;
    }
    /** Проверочный QR на 1 ฿ — только когда открыли реквизиты */
    async function loadQr() {
      try { st.qr = (await api('/autopilot')).qrSum; } catch { st.qr = null; }
      if (st.form === 'pay') { st.drawn.modules = ''; paint(); }
    }
    async function loadPhone() {
      st.phoneAt = Date.now();
      try { st.phone = await api('/workphone'); } catch { /* связи нет — остаётся прошлое */ }
      paint();
    }
    const setPhone = (body, done) => run(async () => { st.phone = await api('/workphone', { body }); }, done);

    /** Реквизиты и получатели тревог: форма раскрывается под модулями */
    function form() {
      if (st.form === 'who') {
        const a = st.d.autopilot;
        return `<div class="pl-form"><h4>${esc(tr('Кто получает тревоги и решения'))}</h4><div class="pl-seg">${a.people.map((p) => `<button type="button" data-pl-who="${esc(p.id)}" aria-pressed="${a.recipients.includes(p.id)}"${p.telegram ? '' : ' disabled'}>${esc(p.name)}${p.telegram ? '' : ` · ${esc(tr('нет Telegram'))}`}</button>`).join('')}</div>
          <p class="pl-dim">${esc(tr('Telegram привязывается в «Настройки» → «Отчёты».'))}</p></div>`;
      }
      if (st.form === 'people') return people();
      if (st.form === 'phone') return phone();
      if (st.form === 'from') return `<form class="pl-form pl-req pl-from" data-pl-from data-nodraft autocomplete="off"><h4>${esc(tr('О каких расходах писать вам в Telegram'))}</h4>
        <label>${esc(tr('От суммы, ฿'))}<input name="from" type="number" min="0" max="1000000" step="1" inputmode="numeric" required value="${st.d.autopilot.expenseFrom || 0}"></label><button type="submit" class="pl-go">${esc(tr('Сохранить'))}</button>
        <p class="pl-dim">${esc(tr('0 – о каждом. Расход записывается в любом случае, машину и работы бот спрашивает у сотрудника всегда.'))}</p></form>`;
      if (st.form !== 'pay') return '';
      const r = st.d.autopilot.requisites;
      const q = st.d.autopilot.qrSum;
      // Сумма в QR магазина: сначала проверочная оплата на 1 ฿, потом бот подставляет сумму клиентам
      const qrBox = !q ? '' : q.ok ? `<p class="pl-dim">✅ ${esc(tr('QR с суммой проверен: бот подставляет сумму сам.'))} ${btn('data-pl-qrsum="0"', tr('Выключить'))}</p>`
        : st.qr?.test ? `<div class="pl-qrsum"><div class="pl-qr"><img src="${esc(st.qr.test)}" alt="${esc(tr('Проверочный QR на 1 ฿'))}"></div><div><p>${esc(tr('Проверьте QR с суммой: отсканируйте его в приложении тайского банка. Сумма 1 ฿ должна подставиться сама. Оплатите и проверьте, что деньги пришли в магазин.'))}</p>
          ${btn('data-pl-qrsum="1"', tr('1 ฿ пришёл, включить'), 'pl-go')}<p class="pl-dim">${esc(tr('Пока не проверено, клиент вводит сумму сам.'))}</p></div></div>` : '';
      const val = (way, k) => esc(st.draft[way]?.[k] ?? r[way]?.[k] ?? '');
      const field = (way, k, label, more = '') => `<label>${esc(tr(label))}<input name="${k}" value="${val(way, k)}" autocomplete="off" ${more}></label>`;
      const box = (way, title, fields, after = '') => `<form class="pl-req" data-pl-req="${way}" data-nodraft autocomplete="off"><h4>${esc(tr(title))}<span>${r[way] ? esc(tr('внесены')) : ''}</span></h4>${fields}<button type="submit" class="pl-go">${esc(tr('Сохранить'))}</button>${after}</form>`;
      return `<div class="pl-form"><p>${esc(tr('Эти данные бот отправляет клиентам. Хранятся только на сервере; о каждой правке сразу узнают владелец и админы.'))}</p><div class="pl-reqs">
        ${box('thb', 'Тайский счёт', field('thb', 'bank', 'Банк') + field('thb', 'account', 'Номер счёта', 'inputmode="numeric"') + field('thb', 'promptpay', 'PromptPay (телефон или номер)', 'inputmode="numeric"') + field('thb', 'name', 'Имя получателя') + field('thb', 'qr', 'QR магазина: текст из кода'), qrBox)}
        ${box('rub', 'Рубли', field('rub', 'bank', 'Банк') + field('rub', 'card', 'Номер карты', 'inputmode="numeric"') + field('rub', 'phone', 'Телефон для СБП', 'inputmode="tel"') + field('rub', 'name', 'Имя получателя') + field('rub', 'rate', 'Свой курс: рублей за 1 ฿ (пусто – по курсу банка)', 'inputmode="decimal"'))}
        ${box('usdt', 'USDT', `<label>${esc(tr('Сеть'))}<select name="network">${st.d.autopilot.networks.map((n) => `<option${(st.draft.usdt?.network ?? r.usdt?.network) === n ? ' selected' : ''}>${n}</option>`).join('')}</select></label>${field('usdt', 'address', 'Адрес кошелька')}${field('usdt', 'rate', 'Свой курс: ฿ за 1 USDT (пусто – по рынку)', 'inputmode="decimal"')}`)}
        ${box('intl', 'Перевод из-за границы', field('intl', 'bank', 'Банк') + field('intl', 'account', 'Номер счёта', 'inputmode="numeric"') + field('intl', 'name', 'Имя получателя') + field('intl', 'swift', 'SWIFT') + field('intl', 'address', 'Адрес банка'))}
      </div></div>`;
    }

    /* ------------------------------------------------------------ Радар */

    const RING = { in: [100, 260], out: [80, -80] };
    /** Метки без наложений: подписанные (сегодня, завтра, ближайшие документы) ищут свободное место, остальные — точки */
    function layout() {
      const L = st.d.radar.map((b, i) => ({ ...b, i, car: car(b.v) })).filter((b) => b.car);
      const placed = [[-13, -13, 13, 13]];
      const out = [];
      const boxOf = (x, y, w) => [x - w / 2, y - 3.9, x + w / 2, y + 3.9];
      // подпись не выходит на кольцо недели, где стоят точки
      const clear = (q) => [q[0], q[2]].every((x) => [q[1], q[3]].every((y) => Math.hypot(x, y) < 41.5)) && placed.every((p) => q[2] < p[0] || q[0] > p[2] || q[3] < p[1] || q[1] > p[3]);
      const xy = (r, a) => [Math.cos(a * Math.PI / 180) * r, Math.sin(a * Math.PI / 180) * r];
      const put = (b, rs, a0, a1, label) => {
        const w = Math.max(6, label.length * 1.5 + 1);
        for (const r of rs) for (let k = 0; k <= 24; k += 1) {
          // от середины сектора к краям
          const a = (a0 + a1) / 2 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (a1 - a0) / 26;
          const [x, y] = xy(r, a);
          const q = boxOf(x, y, w);
          if (clear(q)) { placed.push(q); out.push({ ...b, x, y, label }); return true; }
        }
        return false;
      };
      const near = L.filter((b) => (b.d === 'in' || b.d === 'out') && b.o <= 1).sort((a, b) => a.o - b.o);
      const docs = L.filter((b) => b.d === 'doc' || b.d === 'svc').sort((a, b) => a.o - b.o);
      const dots = L.filter((b) => (b.d === 'in' || b.d === 'out') && b.o > 1);
      for (const b of near) {
        const [a0, a1] = RING[b.d];
        if (!put(b, b.o === 0 ? [21, 24, 18, 27] : [31, 28, 33, 35, 26], a0 + (a1 - a0) * 0.06, a1 - (a1 - a0) * 0.14, short(b.car))) dots.unshift(b);
      }
      const tail = [];
      docs.forEach((b, n) => { if (n > 2 || !put(b, [32, 26, 36], 228, 312, short(b.car))) tail.push(b); });
      const ring = (list, a0, a1, r) => list.forEach((b, n) => { const [x, y] = xy(r + (n % 2 ? 1.2 : -1.2), a0 + (a1 - a0) * (n + 0.5) / list.length); out.push({ ...b, x, y, label: '' }); });
      ring(dots.filter((b) => b.d === 'in'), 98, 216, 45);
      ring(dots.filter((b) => b.d === 'out'), 82, -36, 45);
      ring(tail, 226, 314, 46);
      return out;
    }
    const BLIP = { in: 'in', out: 'out', doc: 'tax', svc: 'repair' };
    /** Слово под значком в середине: пока их один-два, место есть */
    const CORE = { here: 'приехал', late: 'опоздал', tax: 'ОСАГО', repair: 'ремонт', trouble: 'тревога' };
    const DIR = { in: 'возврат', out: 'выдача', doc: 'налог и ОСАГО до', svc: 'сервис до' };
    function scope() {
      const list = st.marks = layout();
      const marks = list.map((b) => {
        const t = `${full(b.car)}: ${tr(DIR[b.d])} ${day(b.o)}`;
        return `<button type="button" class="pl-blip is-${b.d}${b.label ? '' : ' is-dot'}${b.bad ? ' is-bad' : b.o === 0 && !['doc', 'svc'].includes(b.d) ? ' is-soon' : ''}" style="left:${(50 + b.x).toFixed(1)}%;top:${(50 - b.y).toFixed(1)}%" data-pl-fly="${b.i}" title="${esc(t)}" aria-label="${esc(t)}">${svg(BLIP[b.d])}${b.label ? `<span>${esc(b.label)}</span>` : ''}</button>`;
      }).join('');
      const c = st.d.centre;
      const toks = c.slice(0, 7).map((x, i) => {
        const a = (-90 + i * 360 / Math.min(7, c.length)) * Math.PI / 180;
        return `<button type="button" class="pl-tok${['here', 'late', 'trouble', 'promise'].includes(x.kind) ? ' is-hot' : ''}" style="--c:${COLOUR[x.kind]};left:${(50 + Math.cos(a) * 32).toFixed(1)}%;top:${(50 + Math.sin(a) * 32).toFixed(1)}%" data-pl-item="c:${i}" title="${esc(tr(x.title))}" aria-label="${esc(tr(x.title))}">${svg(x.kind)}${c.length < 3 ? `<span>${esc(tr(CORE[x.kind] || ''))}</span>` : ''}</button>`;
      }).join('');
      return `<div class="pl-scope"><div class="pl-glass"><div class="pl-sweep"></div></div>
        <svg class="pl-rings" viewBox="0 0 200 200" aria-hidden="true"><g fill="none" stroke="#ff8a1f" stroke-opacity=".34" stroke-width=".5"><circle cx="100" cy="100" r="58"/><circle cx="100" cy="100" r="78"/><circle cx="100" cy="100" r="90"/><circle cx="100" cy="100" r="99.6"/><path d="M100 0V74M78 116L18 160M122 116L182 160" stroke-dasharray="2 2"/></g>
        <g fill="#d5a578" font-size="5" text-anchor="middle"><text x="100" y="48">${esc(tr('сегодня'))}</text><text x="100" y="28">${esc(tr('завтра'))}</text><text x="100" y="15.500">${esc(tr('неделя'))}</text><text x="100" y="6">${esc(tr('месяц'))}</text></g></svg>
        <span class="pl-side" style="left:0">${svg('in')}${esc(tr('Садятся: возвраты'))}</span><span class="pl-side" style="right:0">${svg('out')}${esc(tr('Взлетают: выдачи'))}</span><span class="pl-side is-low">${esc(tr('Документы и сервис'))}</span>
        <div class="pl-core"><b>${c.length || '✓'}</b>${toks}</div>${marks}</div><p class="pl-legend pl-keys"><span class="is-soon">${svg('in')}${esc(tr('сегодня'))}</span><span>${svg('in')}${esc(tr('завтра и позже'))}</span><span class="is-bad">${svg('out')}${esc(tr('два клиента на одни дни'))}</span><span class="is-doc">${svg('tax')}${esc(tr('налог и ОСАГО'))}</span><span class="is-svc">${svg('repair')}${esc(tr('сервис'))}</span></p>${near(list)}<p class="pl-dim pl-hint">${esc(list.length ? tr('Нажмите на любой значок: покажу, что происходит, кого спросить и что сделать.') : tr('На радаре пусто.'))}</p>`;
    }
    /** На телефоне подписи не помещаются — тот же список словами */
    function near() {
      const row = (title, f) => { const L = st.d.radar.map((b, i) => ({ ...b, i })).filter(f); return L.length ? `<div><b>${esc(tr(title))}</b><span>${L.map((b) => btn(`data-pl-fly="${b.i}"`, full(car(b.v)), b.bad ? 'pl-chip is-bad' : 'pl-chip')).join('')}</span></div>` : ''; };
      return `<div class="pl-near">${row('Сегодня вернут', (b) => b.d === 'in' && b.o === 0)}${row('Сегодня берут', (b) => b.d === 'out' && b.o === 0)}${row('Завтра вернут', (b) => b.d === 'in' && b.o === 1)}${row('Завтра берут', (b) => b.d === 'out' && b.o === 1)}</div>`;
    }
    /** Что в центре: не уйдёт, пока не закрыто */
    function centre() {
      if (!st.d.centre.length) return `<p class="pl-dim">${esc(tr('Пусто: никто не ждёт, сроки в порядке.'))}</p>`;
      return st.d.centre.map((x, i) => `<div data-pl-row="c:${i}" style="--c:${COLOUR[x.kind]}">${svg(x.kind)}<span><b>${esc(tr(x.title))}</b><span class="pl-chips">${x.items.map((e) => btn(`data-pl-card="e=${e.id}"`, tr(e.name), 'pl-chip')).join('')}</span></span>${x.kind === 'promise' ? '' : btn(`data-pl-done="c:${i}"`, tr('Принял'))}</div>`).join('');
    }

    /* ------------------------------------------------------------ Кто пишет */

    const LIVE_MS = 10 * 60000;
    /**
     * Что с разговором и нужно ли что-то делать. now — говорят прямо сейчас (последнее слово не старше 10 минут), wait — клиент
     * написал и ждёт нас, owed — бот обещал менеджера, а человек не ответил (что бы ни было с бронью), done — чек или бронь
     * есть, quiet — мы ответили, молчит клиент
     */
    function talkState(c) {
      if (c.owed) return ['owed', tr('ждёт менеджера {t}', { t: ago(c.owed.since) }), c.owed.kind === 'lead' ? tr('Клиент ждёт ответа того, кто ведёт разговор. Нажмите «Отвечу сам» или поторопите.') : tr('Бот обещал, что ответит менеджер, но никто не ответил. Нажмите «Отвечу сам».')];
      if (c.wait === 'client') {
        if (now() - c.since < LIVE_MS) return ['now', tr('идёт переписка'), c.held ? tr('Клиент только что написал, разговор ведёт человек: ответ за вами.') : tr('Клиент только что написал, бот отвечает. Делать ничего не нужно.')];
        return ['wait', tr('ждёт ответа {t}', { t: ago(c.since) }), c.held ? tr('Разговор ведёт человек, клиент ждёт ответа. Нажмите «Отвечу сам».') : tr('Клиент ждёт дольше 10 минут. Нажмите «Отвечу сам» или попросите бота написать.')];
      }
      if (now() - (c.at || c.since) < LIVE_MS) return ['now', tr('идёт переписка'), tr('Разговор идёт прямо сейчас, вмешиваться не нужно.')];
      if (c.step === 5) return ['done', tr('готово'), tr('Чек или бронь есть, делать ничего не нужно.')];
      return ['quiet', c.kind === 'client' ? tr('клиент молчит {t}', { t: ago(c.at || c.since) }) : ago(c.at || c.since), c.kind === 'client' ? tr('Мы ответили, слово за клиентом. Хотите подтолкнуть: попросите бота написать.') : ''];
    }
    function flow() {
      const all = st.d.talks;
      const L = all.filter((c) => !st.off.has(c.kind));
      const seg = Object.entries(KINDS).map(([k, t]) => `<button type="button" data-pl-kind="${k}" aria-pressed="${!st.off.has(k)}">${esc(tr(t))} ${all.filter((c) => c.kind === k).length}</button>`).join('');
      const row = (c) => {
        const what = [c.today ? '' : c.tomorrow ? '' : c.from !== null && c.kind === 'client' && !c.issued ? day(c.from) : '', c.model, c.discount ? tr('просит скидку') : ''].filter(Boolean).join(', ') || tr(c.text);
        const flag = c.today ? `<em class="is-today">${esc(tr('на сегодня'))}</em>` : c.tomorrow ? `<em>${esc(tr('на завтра'))}</em>` : '';
        const [state, word, todo] = talkState(c);
        const bar = c.step ? `<span class="pl-stage"><span class="pl-bar${c.step === 5 ? ' is-paid' : ''}">${STEPS.map((_, k) => `<i class="${k <= c.step ? 'on' : ''}"></i>`).join('')}</span>${esc(tr(STEPS[c.step]))}</span>` : `<span class="pl-stage">${esc(c.role ? tr(c.role) : tr(KINDS[c.kind]))}</span>`;
        return `<button type="button" class="pl-row is-${state}${c.today ? ' is-today' : ''}" data-pl-talk="${esc(c.key)}" aria-pressed="${c.key === st.sel}" title="${esc(todo)}"><b>${esc(c.name || tr('Без имени'))}</b><span>${flag}${esc(what)}</span>${bar}<small><i></i>${esc(word)}</small></button>`;
      };
      const many = (k) => L.filter((c) => talkState(c)[0] === k).length;
      const key = [['owed', 'ждёт менеджера'], ['now', 'идёт переписка'], ['wait', 'клиент ждёт ответа'], ['quiet', 'клиент молчит'], ['done', 'чек или бронь есть']].map(([k, t]) => `<span class="is-${k}"><i></i>${esc(tr(t))} <b>${many(k)}</b></span>`).join('');
      return `<div class="pl-seg">${seg}</div><p class="pl-legend pl-states">${key}</p><div class="pl-rows">${L.map(row).join('') || `<p class="pl-dim">${esc(tr('За сутки никто не писал.'))}</p>`}</div>`;
    }

    function talkHead() {
      const c = st.d.talks.find((x) => x.key === st.sel);
      if (!c) return '';
      return `<h4>${esc(c.name || tr('Без имени'))}<span>${esc([c.line === 'work' ? tr('рабочий телефон') : c.channel === 'whatsapp' ? 'WhatsApp' : 'Telegram', c.step ? tr(STEPS[c.step]) : tr(c.role || ''), c.held ? tr('ведёт человек') : ''].filter(Boolean).join(', '))}</span></h4><p class="pl-todo is-${talkState(c)[0]}"><i></i>${esc(talkState(c)[2] || talkState(c)[1])}</p>`;
    }
    function talkBody() {
      const t = st.talk;
      const c = st.d.talks.find((x) => x.key === st.sel);
      if (!c) return `<p class="pl-dim">${esc(tr('Нажмите на строку: здесь откроется переписка.'))}</p>`;
      const list = t && t.key === st.sel ? t.messages.slice(-6) : null;
      const said = list ? list.map((m) => `<div class="pl-msg${m.who === 'client' ? '' : m.who === 'system' ? ' is-sys' : ' is-me'}">${esc(String(m.text || (m.media ? tr('вложение') : '')).slice(0, 600))}${under(String(m.text || '').slice(0, 600))}<small>${esc(hm(Date.parse(m.at)))}</small></div>`).join('') : `<p class="pl-dim">${esc(tr('Загружаю…'))}</p>`;
      const o = st.order;
      const pend = o && o.key === st.sel ? `<div class="pl-msg is-me is-order">${esc(o.title)}<small>${esc(o.left > 0 ? tr('бот напишет через {n} с', { n: o.left }) : tr('отправляю…'))}</small></div>${o.left > 0 ? btn('data-pl-undo', tr('Отменить')) : ''}` : '';
      const cmds = `${c.kind === 'client' ? `<p class="pl-ask"><b>${esc(tr('Попросить бота написать клиенту'))}</b>${esc(tr('Не обязательно: бот ведёт разговор сам. Нажмите, если хотите что-то уточнить или сдвинуть разговор. Бот напишет через 5 секунд, можно отменить.'))}</p>` : ''}<div class="pl-cmds">${c.kind === 'client' ? ORDERS.map(([k, t2]) => btn(`data-pl-order="${k}"${o ? ' disabled' : ''}`, tr(t2))).join('') : ''}${btn('data-pl-self', tr('Отвечу сам'))}${btn(`data-pl-card="${ref({ chat: c.key })}"`, tr('Спросить и сделать'), 'pl-go')}</div>`;
      return said + pend + cmds;
    }

    /* ------------------------------------------------------------ Нужны вы */

    function help() {
      const card = (e, i) => {
        // вопрос клиента виден сразу, без открытия переписки
        const said = e.kind === 'clash' ? null : st.d.talks.find((c) => (e.chat && c.key === e.chat) || (e.request && c.requestId === e.request));
        return `<article class="pl-al${e.kind === 'noanswer' ? ' is-hot' : ''}"><b>${esc(tr(e.title))}</b><p>${esc(tr(e.text))}</p>${said?.wait === 'client' && said.text ? `<p class="pl-quote">«${esc(said.text.slice(0, 220))}»${under(said.text.slice(0, 220))}</p>` : ''}${desk.note(e.id)}<div class="pl-acts">${btn(`data-pl-card="e=${e.id}"`, tr('Спросить и сделать'), 'pl-go')}${e.chat ? btn(`data-pl-chat="${esc(e.chat)}"`, tr('Переписка')) : ''}${decide(e)}${e.data?.acts ? '' : btn(`data-pl-done="r:${i}"`, tr('Принял'))}</div>${e.data?.own ? ownForm(e) : ''}</article>`;
      };
      const reds = st.d.reds.map(card).join('') || `<p class="pl-none">${esc(tr('Красного нет.'))}</p>`;
      // Вопрос, на который бот не знает ответа, деньги, которые не сошлись, новая группа: есть кнопки – решаем прямо здесь
      const own = (e) => ['staff_ask', 'cash'].includes(e.kind) || Boolean(e.data?.acts?.length);
      const asks = st.d.yellow.flatMap((g) => g.items).filter(own).map((e) => card(e, 0).replace('class="pl-al"', 'class="pl-al is-y"')).join('');
      const yel = asks + st.d.yellow.map((g, i) => (g.items.every(own) ? '' : `<article class="pl-al is-y"><b>${esc(g.items.length > 1 ? `${tr(g.title)}: ${g.items.length}` : tr(g.title))}</b>${g.items.some((e) => ['today', 'group', 'receipt'].includes(e.kind)) ? g.items.map((e) => `<p>${esc(`${tr(e.title)}. ${tr(e.text)}`)}</p>${btn(`data-pl-card="e=${e.id}"`, tr('Спросить и сделать'), 'pl-chip')}`).join('') : `<div class="pl-chips">${g.items.map((e) => btn(`data-pl-card="e=${e.id}"`, tr(e.name), 'pl-chip')).join('')}</div>`}<div class="pl-acts">${btn(`data-pl-done="y:${i}"`, tr('Принял'))}</div></article>`)).join('');
      return `<h3>${esc(tr('Нужны вы'))}</h3>${reds}${yel ? `<h3>${esc(tr('Подождёт'))}</h3>${yel}` : ''}`;
    }
    // Решение – там же, где вопрос: те же кнопки, что в Telegram
    const decide = (e) => (e.data?.acts || []).map((a) => btn(`data-pl-act="${e.id}:${esc(a.act)}:${esc(String(a.value))}"`, tr(a.label), a.main ? 'pl-go' : '')).join('');
    const ownForm = (e) => `<form class="pl-own" data-pl-own="${e.id}" data-nodraft><input name="v" autocomplete="off" inputmode="${e.data.ownHint ? 'text' : 'decimal'}" placeholder="${esc(tr(e.data.ownHint || 'Своя цифра: 12 % или 9 500'))}" aria-label="${esc(tr(e.data.ownHint || 'Своя цифра'))}"><button type="submit">${esc(tr(e.data.ownGo || 'Дать'))}</button></form>`;

    /* ------------------------------------------------------------ Движение */

    const moveState = (m) => (m.still ? 'still' : m.wait === 'client' ? 'client' : 'go');
    const MOVE = { still: 'Стоят', client: 'Ждут нас', go: 'Идут' };
    function moves() {
      const all = st.d.moves;
      const L = all.filter((m) => !st.moves.has(moveState(m)));
      const seg = Object.entries(MOVE).map(([k, t]) => `<button type="button" data-pl-move="${k}" aria-pressed="${!st.moves.has(k)}"><i class="is-${k}"></i>${esc(tr(t))} ${all.filter((m) => moveState(m) === k).length}</button>`).join('');
      const row = (m) => {
        const s = moveState(m);
        const word = m.wait === 'none' ? tr('переписки нет') : m.wait === 'client' ? tr('клиент ждёт нас {t}', { t: ago(m.since) }) : tr('ждём клиента {t}', { t: ago(m.since) });
        const marks = [tr(STAGE[m.stage] || m.stage), m.paid ? tr('предоплата {s}', { s: money(m.paid) }) : m.receipt ? tr('чек есть') : '', m.confirmed ? tr('клиент подтвердил') : m.kind === 'booking' ? tr('не подтверждена') : ''].filter(Boolean);
        const mine = m.plate ? st.d.fleet.find((v) => v.plate === m.plate) : null;
        const open = [mine || m.chat ? btn(`data-pl-card="${mine ? ref({ v: mine.id, d: 'out', o: m.from }) : ref({ chat: m.chat })}"`, tr('Спросить и сделать'), 'pl-go') : '', m.chat ? btn(`data-pl-chat="${esc(m.chat)}"`, tr('Переписка')) : '', m.dealId ? btn(`data-pl-deal-open="${m.dealId}"`, m.num ? tr('Бронь {n}', { n: m.num }) : tr('Бронь')) : '', m.requestId ? btn(`data-pl-req-open="${m.requestId}"`, tr('Заявка {n}', { n: m.requestId })) : ''].join('');
        return `<article class="pl-mv is-${s}"><b class="${m.from === 0 ? 'is-today' : ''}">${esc(day(m.from))}</b><span><b>${esc([m.model === 'Question' ? tr('Вопрос') : m.model, m.plate].filter(Boolean).join(' ') || tr('модель не выбрана'))}</b>${esc(m.name)}</span><span>${esc(marks.join(', '))}</span><span class="pl-word"><b>${esc(word)}</b>${esc(tr(m.text).slice(0, 110))}</span><span class="pl-acts">${open}</span></article>`;
      };
      return `<div class="pl-seg">${seg}</div><div class="pl-mvs">${L.map(row).join('') || `<p class="pl-dim">${esc(tr('Здесь пусто.'))}</p>`}</div>`;
    }

    /* ------------------------------------------------------------ Клиенты с рабочего телефона (workLeads.js) */

    const LEAD = { wait: 'Ждут ответа', promised: 'Обещали и не вернулись', priced: 'Получили цену и пропали' };
    const CUR = { THB: '฿', USD: '$', USDT: 'USDT', EUR: '€', RUB: '₽' };
    function leads() {
      const all = st.d.leads || [];
      const seg = Object.entries(LEAD).map(([k, t]) => `<button type="button" data-pl-lead="${k}" aria-pressed="${!st.leads.has(k)}"><i class="is-${k}"></i>${esc(tr(t))} ${all.filter((x) => x.kind === k).length}</button>`).join('');
      const row = (x) => {
        const o = x.offer;
        const sum = o ? `${new Intl.NumberFormat('ru-RU').format(o.sum)} ${CUR[o.cur]}` : '';
        const dates = o && o.from !== null ? `${fmt(o.from, { day: 'numeric', month: 'short' })} – ${fmt(o.to, { day: 'numeric', month: 'short' })}` : '';
        const free = o?.free === null || o?.free === undefined ? '' : o.free ? tr('свободно: {n}', { n: o.free }) : tr('уже занята');
        const word = x.kind === 'wait' ? tr('ждёт {t}', { t: ago(x.since) }) : x.kind === 'promised' ? tr('обещали {t} назад', { t: ago(x.since) }) : tr('цена {t} назад', { t: ago(x.since) });
        const said = x.text ? `${x.kind === 'promised' ? `${tr('Мы')}: ` : ''}${tr(x.text)}` : '';
        return `<article class="pl-mv pl-ld is-${x.kind}"><span><b>${esc(x.name || tr('Клиент …{n}', { n: x.tail }))}</b>${esc([x.name ? `…${x.tail}` : '', x.agent ? tr('агент') : ''].filter(Boolean).join(', '))}</span><span><b>${esc(o?.models.join(', ') || (x.has ? `${x.has.model} ${x.has.plate}` : ''))}</b>${esc([dates, o?.more ? tr('от {s}', { s: sum }) : sum].filter(Boolean).join(', '))}${free ? `<em class="is-${o.free ? 'ok' : 'bad'}">${esc(free)}</em>` : ''}</span><span class="pl-word"><b>${esc(word)}</b>${esc(said.slice(0, 160))}</span><span class="pl-acts">${btn(`data-pl-card="${ref({ chat: x.key })}"`, tr('Спросить и сделать'), x.kind === 'priced' ? '' : 'pl-go')}</span></article>`;
      };
      const L = all.filter((x) => !st.leads.has(x.kind));
      return `<div class="pl-seg">${seg}</div><div class="pl-mvs pl-lds">${L.map(row).join('') || `<p class="pl-dim">${esc(tr(all.length ? 'Здесь пусто.' : 'Всем ответили. Список собирается из переписок рабочего телефона.'))}</p>`}</div>`;
    }

    /* ------------------------------------------------------------ Курьеры */

    function couriers() {
      const { people, tasks } = st.d.couriers;
      const who = people.map((p) => `<button type="button" class="pl-man${p.shift ? ' is-on' : ''}" data-pl-card="${ref({ person: p.id })}"><b>${esc(p.name || tr('Имя не записано'))}</b><span>${esc(p.off ? tr('сегодня выходной') : p.shift ? tr('на смене') : tr('сегодня не писал'))}</span><small>${esc([p.at ? tr('был на связи {t} назад', { t: ago(p.at) }) : '', p.tasks.length ? tr('заданий: {n}', { n: p.tasks.length }) : tr('свободен')].filter(Boolean).join(', '))}</small></button>`).join('');
      const place = (x) => (/^https?:\/\/\S+$/i.test(x || '') ? `<p><a href="${esc(x)}" target="_blank" rel="noopener">${esc(tr('Место на карте'))}</a></p>` : x ? `<p>${esc(x)}</p>` : '');
      // Раздаёт бот (модуль «Курьеры»): кто едет или кого спросили и сколько ждём
      const whom = (t) => (t.run?.state === 'taken' ? tr('едет {n}', { n: t.run.by }) : t.run?.state === 'asked' && t.run.asked.length ? tr('спросили: {n}, ждём «ок» {t}', { n: t.run.asked.join(', '), t: ago(Date.parse(t.run.at)) }) : t.hand ? (t.hand.how === 'sent' ? tr('{n}, поручили с рабочего телефона', { n: t.hand.by }) : t.hand.how === 'driver' ? tr('водитель едет, клиенту написали') : tr('{n}: везёт сам(а), клиенту написали', { n: t.hand.by })) : t.nobody ? tr('никто не взял') : tr('назначены: {n}', { n: t.who.join(', ') }));
      // Красным — только «сейчас» без курьера: у остальных есть время
      const list = tasks.map((t) => `<article class="pl-al ${t.nobody && t.now && !t.day ? '' : 'is-y'}"><b>${esc(t.task === 'change' ? tr('Поменять {a} на {b}', { a: `${t.model} ${t.plate}`, b: `${t.modelTo || ''} ${t.plateTo || ''}` }) : tr(t.task === 'deliver' ? 'Отвезти {a}' : 'Забрать {a}', { a: `${t.model} ${t.plate}` }))}</b><p>${esc([t.day ? tr('завтра') : t.task === 'deliver' ? tr('сегодня') : '', t.now ? tr('сейчас') : t.time, ...(t.money || []), t.helmets ? tr('шлемов: {n}', { n: t.helmets }) : ''].filter(Boolean).map((x) => tr(x)).join(', '))}</p>${place(t.location)}<p>${esc(whom(t))}</p><div class="pl-acts">${btn(`data-pl-card="${ref({ task: t.id })}"`, tr('Спросить и сделать'), t.nobody && !t.day ? 'pl-go' : '')}</div></article>`).join('');
      return `<div class="pl-men">${who || `<p class="pl-dim">${esc(tr('Курьеров в «Доступах» нет.'))}</p>`}</div>${list || `<p class="pl-dim">${esc(tr('Открытых заданий нет.'))}</p>`}`;
    }

    /* ------------------------------------------------------------ Задания и вопросы */

    // Вопрос и ответ — на языке экрана: уже написано на нём — без перевода
    const ours = (t) => W.pick(t.lang, t.text, t.ru);
    const theirs = (a) => W.pick(null, a.text, a.ru);
    const TASK = { wait: 'ждём ответ', answered: 'ответили', taken: 'взяли', no: 'отказ', done: 'закрыто', off: 'больше не ждём' };
    function tasks() {
      const L = st.d.tasks || [];
      const row = (t) => `<button type="button" class="pl-task is-${t.red ? 'red' : t.state}" data-pl-card="${ref({ card: t.card || 'give' })}"><b>${esc(tr(t.name || 'Группа'))}<em>${esc(t.red ? tr('нет ответа {t}', { t: ago(Date.parse(t.at)) }) : `${tr(t.kind === 'note' ? 'отправлено' : TASK[t.state])}${t.open ? ` ${ago(Date.parse(t.at))}` : ''}`)}</em></b><span>${esc(ours(t).slice(0, 160))}</span>${t.answer ? `<span class="pl-said">${esc((theirs(t.answer) || tr('фото')).slice(0, 160))}</span>` : t.passed ? `<span class="pl-dim">${esc(tr('спросили ещё: {name}', { name: t.passed.to }))}</span>` : ''}</button>`;
      const b = st.d.backup || { key: 'none', people: [] };
      return `<div class="pl-acts">${btn('data-pl-card="give=1"', tr('Дать задание'), 'pl-go')}</div>${L.map(row).join('') || `<p class="pl-dim">${esc(tr('За двое суток вопросов и заданий не было.'))}</p>`}
        <label class="pl-backup">${esc(tr('Нет ответа 30 минут – спросить'))}<select data-pl-backup><option value="none">${esc(tr('никого'))}</option>${b.people.map((p) => `<option value="${esc(p.key)}"${p.key === b.key ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>`;
    }

    /* ------------------------------------------------------------ Договоры на сегодня и завтра */

    const PAPERS = { ok: 'документы есть', wait: 'ждём', bad: 'не подходят', look: 'проверьте' };
    function contracts() {
      const list = st.d.contracts || [];
      if (!list.some((x) => x.items.length)) return `<p class="pl-dim">${esc(tr('Сегодня и завтра выдач нет.'))}</p>`;
      return list.map((x, i) => {
        if (!x.items.length) return '';
        const ready = x.items.filter((c) => c.docId).length;
        const name = (c, o) => { const v = st.d.fleet.find((f) => f.plate === c.plate); return v ? `<button type="button" class="pl-link" data-pl-card="${ref({ v: v.id, d: 'out', o })}">${esc(c.model)} <span>${esc(c.plate)}</span></button>` : `<b>${esc(c.model)} <span>${esc(c.plate)}</span></b>`; };
        const row = (c) => {
          const papers = c.papers ? `<em class="is-${c.papers}">${esc(tr(PAPERS[c.papers]))}${c.why ? `: ${esc(c.why.split(', ').map((w) => tr(w)).join(', '))}` : ''}</em>` : '';
          const link = c.docId ? `<a class="pl-btn" href="/api/staff/docs/pdf?id=${c.docId}" target="_blank" rel="noopener">${esc(c.num)}</a>` : c.dealId ? btn(`data-pl-deal-open="${c.dealId}"`, tr('Бронь')) : '';
          return `<article class="pl-ct${c.docId ? '' : ' is-no'}">${name(c, i)}<span>${c.docId ? papers : `<em class="is-wait">${esc(tr('договора нет'))}</em>`}</span>${link}</article>`;
        };
        return `<div class="pl-cts"><h4>${esc(tr(i ? 'Завтра' : 'Сегодня'))}<span>${esc(tr('договоров {a} из {b}', { a: ready, b: x.items.length }))}</span>${ready ? `<a class="pl-btn pl-go" href="/api/staff/pult/contracts?id=${x.day}" target="_blank" rel="noopener">${esc(tr('Печать: {n}', { n: ready }))}</a>` : ''}</h4>${x.items.map(row).join('')}</div>`;
      }).join('');
    }

    /* ------------------------------------------------------------ Две недели и парк */

    function calendar() {
      const seg = `<div class="pl-seg">${[['day', 'По дням'], ['car', 'По технике']].map(([k, t]) => `<button type="button" data-pl-view="${k}" aria-pressed="${st.view === k}">${esc(tr(t))}</button>`).join('')}</div>`;
      const wd = (o) => fmt(o, { weekday: 'short' });
      const we = (o) => dateOf(o).getUTCDay() % 6 === 0;
      if (st.view === 'day') {
        const li = (id, o, out) => { const v = car(id); return v ? `<li class="${out && v.segs.some((s) => s.x && s.a === o) ? 'x' : ''}"><button type="button" data-pl-card="${ref({ v: id, d: out ? 'out' : 'in', o })}">${esc(v.model)}<b>${esc(v.plate)}</b></button></li>` : ''; };
        return `${seg}<div class="pl-days">${st.d.days.map((x) => `<article class="pl-d${we(x.o) ? ' is-we' : ''}"><b>${dateOf(x.o).getUTCDate()}<small>${esc(wd(x.o))}</small></b><ul><li class="h">${esc(tr('Сдают {n}', { n: x.back.length }))}</li>${x.back.map((i) => li(i, x.o)).join('')}</ul><ul class="out"><li class="h">${esc(tr('Берут {n}', { n: x.out.length }))}</li>${x.out.map((i) => li(i, x.o, true)).join('')}</ul>
          <div class="fr"><span>${esc(tr('Свободно'))}</span>${Object.entries(TYPES).map(([k, t]) => `<span>${esc(tr(t).toLowerCase())} <b>${x.free[k] || 0}</b></span>`).join('')}</div></article>`).join('')}</div>`;
      }
      const N = st.d.days.length;
      const bar = (s) => { const a = Math.max(0, s.a), b = Math.min(N, s.b === null ? N : Math.max(s.b, s.a + 0.5)); return b > 0 && a < N ? `<i class="${s.k}${s.x ? ' x' : ''}" style="left:${(a / N * 100).toFixed(2)}%;width:${(Math.max(0.4, b - a) / N * 100).toFixed(2)}%" title="${esc(`${day(s.a)} – ${s.b === null ? '…' : day(s.b)}`)}"></i>` : ''; };
      return `${seg}<div class="pl-gw" tabindex="0" role="region" aria-label="${esc(tr('Календарь по технике'))}"><div class="pl-gt" style="--n:${N}"><div class="hd nm">${esc(tr('Техника'))}</div>${st.d.days.map((x) => `<div class="hd">${dateOf(x.o).getUTCDate()} ${esc(wd(x.o))}</div>`).join('')}
        ${Object.entries(TYPES).map(([k, t]) => `<div class="nm ty">${esc(tr(t))}</div><div class="ln"></div>${st.d.fleet.filter((v) => v.type === k).sort((a, b) => a.model.localeCompare(b.model)).map((v) => `<div class="nm"><button type="button" data-pl-card="v=${v.id}">${esc(v.model)} <b>${esc(v.plate)}</b></button></div><div class="ln">${v.segs.map(bar).join('')}</div>`).join('')}`).join('')}</div></div>
        <p class="pl-legend"><span><i class="r"></i>${esc(tr('аренда'))}</span><span><i class="b"></i>${esc(tr('бронь'))}</span><span><i class="s"></i>${esc(tr('сервис'))}</span><span><i class="x"></i>${esc(tr('два клиента'))}</span></p>`;
    }

    const carNote = (v) => (v.group === 'fix' ? (v.repair === null ? tr('срок не указан') : v.late ? tr('обещали {d}', { d: day(v.repair) }) : tr('до {d}', { d: day(v.repair) }))
      : v.group === 'rent' ? (v.until === null ? tr('срок не указан') : tr('до {d}', { d: day(v.until) })) : v.group === 'ask' ? (v.until !== null && v.until < 0 ? tr('ждали {d}', { d: day(v.until) }) : tr('выдача не записана'))
        : v.next !== null ? tr('выдача {d}', { d: day(v.next) }) : '');
    /** 🚫 Модель, которой сейчас нет, хотя портал считает её свободной: бот, сайт и агенты её не предлагают */
    const dayWord = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(window.STAFF_LANG || 'ru', { day: 'numeric', month: 'long', timeZone: 'UTC' });
    function noSale() {
      const stops = st.d.autopilot.saleStops || [];
      const models = [...new Set(st.d.fleet.map((v) => v.model))].sort((a, b) => a.localeCompare(b));
      const day = (n) => new Date(Date.parse(`${st.d.day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
      return `<div class="pl-nosale"><h4>${esc(tr('Не продаём'))}: ${stops.length}<span>${esc(tr('бот, сайт и агенты не предлагают эти модели, в комбо их нет'))}</span></h4>
        ${stops.length ? `<div class="pl-chips">${stops.map((x) => `<span class="pl-stopsale"><b>${esc(x.model)}</b> ${esc(x.until ? tr('до {d}', { d: dayWord(x.until) }) : tr('пока не снимете запрет'))}${x.why ? `, ${esc(tr(x.why))}` : ''} ${btn(`data-pl-sale="${esc(x.model)}"`, tr('Снова продаём'))}</span>`).join('')}</div>` : ''}
        <form class="pl-nosaleform" data-pl-nosale data-nodraft><label>${esc(tr('Модель'))}<select name="model">${models.map((m) => `<option>${esc(m)}</option>`).join('')}</select></label><label>${esc(tr('До какого числа'))}<input type="date" name="until" value="${day(7)}" min="${st.d.day}" max="${day(60)}" required></label><button type="submit">${esc(tr('Не продавать'))}</button><button type="submit" name="open" value="1" formnovalidate>${esc(tr('Не продавать, пока не сниму'))}</button></form></div>`;
    }
    function park() {
      const F = st.d.fleet;
      const seg = Object.keys(GROUPS).map((k) => `<button type="button" data-pl-off="${k}" aria-pressed="${!st.off.has(k)}"><i class="is-${k}"></i>${esc(tr(SHORT[k]))} ${F.filter((v) => v.group === k).length}</button>`).join('')
        + Object.entries(TYPES).map(([k, t]) => `<button type="button" data-pl-off="${k}" aria-pressed="${!st.off.has(k)}">${esc(tr(t))} ${F.filter((v) => v.type === k).length}</button>`).join('');
      const order = Object.keys(TYPES);
      return `${noSale()}<div class="pl-seg">${seg}</div>
        ${Object.entries(GROUPS).map(([k, [t, sub]]) => {
          const L = F.filter((v) => v.group === k && !st.off.has(k) && !st.off.has(v.type)).sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || a.model.localeCompare(b.model));
          return L.length ? `<div class="pl-grp"><h4>${esc(tr(t))}: ${L.length}<span>${sub ? esc(tr(sub)) : ''}</span></h4><div class="pl-tiles">${L.map((v) => `<button type="button" class="pl-tile is-${k}" data-pl-card="v=${v.id}">${esc(v.model)} <b>${esc(v.plate)}</b><small>${esc(carNote(v))}</small></button>`).join('')}</div></div>` : '';
        }).join('')}`;
    }

    function today() {
      const t = st.d.today;
      const li = (n, a, b) => `<div><b>${n}</b><span>${esc(a)}</span><span class="pl-dim">${esc(b)}</span></div>`;
      return li(t.pickups, tr('выдач впереди'), tr('уже выдали {n}', { n: t.done })) + li(t.returns, tr('возвратов впереди'), t.late ? tr('опаздывают {n}', { n: t.late }) : '')
        + li(t.receipts, tr('чеков от клиентов'), t.unchecked ? tr('ждут проверки {n}', { n: t.unchecked }) : t.receiptsThb ? money(t.receiptsThb) : '') + li(t.talks, tr('разговоров провёл бот'), tr('человеку отдал {n}', { n: t.handed }))
        + (t.cash ? `<div class="is-cash"><b>${esc(money(t.cash.total))}</b><span>${esc(tr('на руках у сотрудников'))}</span><span class="pl-dim">${esc(t.cash.people.map((p) => `${tr(p.name)} ${money(p.thb)}`).join(', '))}</span></div>` : '');
    }
    const log = () => st.d.log.filter((e) => e.level !== 'yellow' || e.by).slice(0, 40).map((e) => `<div><time>${esc(hm(Date.parse(e.at)))}</time><span>${esc(tr(e.title))}${e.by ? `<small>${esc(tr(e.by))}</small>` : ''}</span></div>`).join('') || `<p class="pl-dim">${esc(tr('Записей пока нет.'))}</p>`;

    /* ------------------------------------------------------------ Экран */

    const PARTS = { state: stateBar, modules, radar: scope, centre, flow, thead: talkHead, talk: talkBody, help, leads, moves, tasks, couriers, contracts, calendar, park, today, log };
    const desk = window.STAFF_PULT_DESK.create({ st, esc, tr, hm, ago, btn, ref, api, run: (...a) => run(...a), say: (t) => say(t), root, now });
    Object.assign(PARTS, desk.parts);
    function render() {
      st.drawn = {};
      setTimeout(paint, 0);
      const sec = (cls, title, part, sub = '') => `<section class="pl-${cls}"><h3>${esc(tr(title))}${sub ? `<span>${esc(tr(sub))}</span>` : ''}</h3><div data-pl-part="${part}"></div></section>`;
      return `<section class="pult"><p class="pl-note" data-pl-part="note" role="status"></p><div data-pl-part="later" aria-live="polite"></div><div data-pl-part="state" aria-live="polite"></div>
        <div class="pl-dbar"><div><b data-pl-part="dhead"></b><small data-pl-part="dseen"></small></div><div class="pl-dcount" data-pl-part="dcount"></div><div data-pl-part="dpower"></div></div>
        <div class="pl-desk">
          ${sec('bnow', 'ИИ-диспетчер: что делает сейчас', 'dnow')}
          ${sec('blog', 'Лента решений', 'dfeed', 'за сегодня')}
          <div class="pl-modbox" data-pl-part="modules"></div>
          <section class="pl-radar"><h3>${esc(tr('Радар'))}<span>${esc(tr('возвраты и выдачи на неделю, документы на месяц'))}</span></h3><div data-pl-part="radar"></div><h3>${esc(tr('Сейчас в центре'))}<span>${esc(tr('не уйдёт, пока не закрыто'))}</span></h3><div class="pl-now" data-pl-part="centre"></div></section>
          <section class="pl-flow"><h3>${esc(tr('Кто пишет прямо сейчас'))}<span>${esc(tr('за сутки'))}</span></h3><div data-pl-part="flow"></div>
            <div class="pl-talk"><div data-pl-part="thead"></div><div data-pl-part="talk"></div><form class="pl-say" data-pl-say data-nodraft><input name="text" maxlength="600" autocomplete="off" aria-label="${esc(tr('Указание боту своими словами'))}" placeholder="${esc(tr('Своими словами: спроси, сколько их человек'))}"><button type="submit" class="pl-go">${esc(tr('Пусть бот напишет'))}</button></form></div></section>
          <section class="pl-help" data-pl-part="help"></section>
          ${sec('tasks', 'Задания', 'tasks', 'кому поручили и что ответили')}
          ${sec('men-box', 'Курьеры', 'couriers')}
          ${sec('today', 'Сегодня', 'today')}
          ${sec('ctr', 'Договоры', 'contracts', 'на сегодня и завтра')}
          ${sec('leads', 'Клиенты с рабочего телефона', 'leads', 'кому не ответили, кому обещали, кто получил цену и пропал')}
          ${sec('moves', 'Заявки и брони в работе', 'moves', 'что с ними происходит, на две недели вперёд')}
          ${sec('cal', 'Две недели вперёд', 'calendar')}
          ${sec('park', 'Весь парк', 'park')}
          ${sec('log', 'Журнал', 'log')}
        </div></section>`;
    }
    function put(part, html) {
      if (st.drawn[part] === html) return;
      const node = root()?.querySelector(`[data-pl-part="${part}"]`);
      if (!node) return;
      // Диспетчер печатает свою цифру – не стираем её обновлением
      if (['help', 'dnow'].includes(part) && document.activeElement?.value && node.contains(document.activeElement)) return;
      st.drawn[part] = html;
      node.innerHTML = html;
    }
    function paint() {
      if (!root()) return;
      const lost = st.okAt && Date.now() - st.okAt > 60000;
      // Карточку закрыли, а отправка ещё ждёт свои 5 секунд — отменить можно и здесь
      const late = card.pending();
      put('later', late ? `<div class="pl-later"><span><b>${esc(tr(late.title))}</b> ${esc(late.left > 0 ? tr('через {n} с', { n: late.left }) : tr('отправляю…'))}</span>${late.left > 0 ? btn('data-pl-later', tr('Отменить')) : ''}</div>` : '');
      put('note', esc(st.msg || (lost ? tr('Нет связи, показано последнее') : '')));
      root().querySelector('[data-pl-say]').hidden = !st.d?.talks.some((c) => c.key === st.sel);
      if (!st.d) { put('state', `<p class="pl-dim">${esc(tr('Загружаю…'))}</p>`); return; }
      for (const [k, fn] of Object.entries(PARTS)) {
        // Пока вносят реквизиты, форму не перерисовываем
        if (k === 'tasks' && document.activeElement?.matches?.('[data-pl-backup]')) continue;
        if (k === 'modules' && st.drawn.modules && document.activeElement?.closest('.pl-form') && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) continue;
        if (k === 'park' && st.drawn.park && document.activeElement?.closest?.('[data-pl-nosale]')) continue;
        put(k, fn());
      }
      desk.robot();
    }

    async function load() {
      if (st.loading) return;
      st.loading = true;
      st.asked = Date.now();
      try {
        const d = await api(`/pult?lang=${window.STAFF_LANG}`);
        W.phrases(d.phrases);
        Object.assign(st, { d, drift: d.now - Date.now(), okAt: Date.now() });
        if (!d.talks.some((c) => c.key === st.sel)) st.sel = d.talks.find((c) => c.kind === 'client')?.key || d.talks[0]?.key || null;
        loadTalk();
      } catch { /* связи нет — остаётся прошлое и надпись */ }
      st.loading = false;
      paint();
    }
    async function loadTalk() {
      const key = st.sel;
      if (!key) return;
      const at = st.d.talks.find((c) => c.key === key)?.at;
      if (st.talk?.key === key && st.talk.at === at) return;
      try {
        const r = await api(`/bots/chat?key=${encodeURIComponent(key)}`);
        if (st.sel === key) st.talk = { key, at, messages: (r.messages || []).filter((m) => !m.deleted) };
      } catch { if (st.sel === key) st.talk = { key, at, messages: [] }; }
      paint();
    }
    function tick() {
      card.tick();
      if (!root() || document.hidden) return;
      if (st.order && st.order.left > 0) { st.order.left -= 1; if (st.order.left === 0) sendOrder(); }
      paint();
      if (Date.now() - st.asked > EVERY_MS) load();
      // Пока телефон не привязан, код меняется сам — спрашиваем чаще
      if (st.form === 'phone' && Date.now() - st.phoneAt > (st.phone?.linked ? EVERY_MS : 4000)) loadPhone();
    }
    setInterval(tick, 1000);

    /* ------------------------------------------------------------ Действия */

    const ERR = {
      not_ready: 'Не хватает данных: модуль не включён', not_written: 'Клиент ещё не писал: первыми не пишем', ai_failed: 'ИИ сейчас не отвечает, попробуйте готовую фразу', send_failed: 'Сообщение не ушло, попробуйте ещё раз',
      bad_account: 'Проверьте номер счёта: 10–12 цифр', bank_required: 'Укажите банк', bad_qr: 'Это не QR магазина: вставьте текст из кода целиком', bad_swift: 'SWIFT: 8 или 11 букв и цифр', bad_until: 'Дата – от сегодня и не дальше двух месяцев', bad_promptpay: 'PromptPay: 10 цифр телефона или 13 цифр номера', name_required: 'Укажите имя получателя', bad_card: 'В номере карты опечатка',
      bad_sum: 'Сумма: целое число от 0 до 1 000 000',
      bad_phone: 'Телефон для СБП: 11 цифр, начиная с 7', bad_network: 'Выберите сеть', bad_address: 'В адресе кошелька опечатка', bad_rate: 'Курс похож на опечатку: проверьте число', gone: 'Уже решено',
      bad_phone_number: 'Проверьте номер: с кодом страны, например 66…', not_waiting_for_link: 'Код ещё готовится, попробуйте через несколько секунд', code_is_coming: 'Код уже запрошен, подождите несколько секунд', code_limit: 'WhatsApp просит подождать: слишком много попыток подряд. Повторите через час', code_refused: 'WhatsApp не принял этот номер. Проверьте его и попробуйте ещё раз', not_connected: 'WhatsApp не ответил, попробуйте ещё раз через минуту', already_linked: 'Телефон уже привязан', wabot_unreachable: 'Телефонный модуль ещё запускается, попробуйте через минуту'
    };
    function say(text) {
      st.msg = text;
      paint();
      setTimeout(() => { if (st.msg === text) { st.msg = ''; paint(); } }, 6000);
    }
    async function run(fn, done = '') {
      if (st.busy) return;
      st.busy = '1';
      try { await fn(); if (done) say(done); } catch (err) { say(tr(ERR[err?.code] || 'Не получилось, попробуйте ещё раз')); }
      st.busy = '';
      await load();
    }
    const post = (body) => run(async () => { st.d.autopilot = await api('/autopilot', { body }); st.drawn.modules = ''; });

    /** Решение диспетчера (скидка, оплата): ответ сервера – словами в верхней строке */
    const decided = (id, act, value) => run(async () => { const r = await api('/pult/act', { body: { id, act, value } }); if (r.text) { W.phrases(r.phrases); say(tr(r.text)); } });

    function order(key, payload, title) {
      if (st.order) return;
      st.order = { key, payload, title, left: UNDO_S };
      paint();
    }
    async function sendOrder() {
      const o = st.order;
      await run(async () => { try { await api('/pult/say', { body: { chat: o.key, ...o.payload } }); st.talk = null; } finally { st.order = null; } }, tr('Бот написал клиенту'));
    }
    const listOf = (ref) => { const [k, i] = ref.split(':'); return k === 'c' ? st.d.centre[i]?.items : k === 'y' ? st.d.yellow[i]?.items : st.d.reds[i] ? [st.d.reds[i]] : null; };
    const flip = (set, k, name) => { if (set.has(k)) set.delete(k); else set.add(k); keep.set(name, [...set]); paint(); };

    function onClick(event) {
      const b = event.target.closest('button');
      if (!b || !b.closest('.pult') || !st.d) return false;
      const x = b.dataset;
      if (x.dk) desk.click(x);
      else if ('plStop' in x) post({ stop: !st.d.autopilot.stopped });
      else if (x.plMod) post({ module: x.plMod, on: b.getAttribute('aria-checked') !== 'true' });
      else if (x.plSale) run(async () => { st.d.autopilot = await api('/autopilot', { body: { allowSale: x.plSale } }); st.drawn.park = ''; }, tr('Модель снова в продаже'));
      else if (x.plForm) { st.form = st.form === x.plForm ? null : x.plForm; st.drawn.modules = ''; paint(); if (st.form === 'phone') loadPhone(); if (st.form === 'pay') loadQr(); }
      else if (x.plQrsum) run(async () => { st.d.autopilot = await api('/autopilot', { body: { qrSum: x.plQrsum === '1' } }); st.qr = st.d.autopilot.qrSum; st.drawn.modules = ''; }, tr('Сохранено'));
      else if ('plUnlink' in x) { if (window.confirm(tr('Отвязать рабочий телефон? Бот перестанет читать его и отвечать.'))) setPhone({ logout: true }); }
      else if (x.plGset) { const f = b.closest('[data-pl-group]'); setPhone({ group: { ...groupOf(f), state: x.plGset } }); }
      else if (x.plLang) { const [key, lang] = x.plLang.split(':'); post({ person: key, lang }); }
      else if (x.plWho) { const r = st.d.autopilot.recipients; post({ recipients: r.includes(x.plWho) ? r.filter((i) => i !== x.plWho) : [...r, x.plWho] }); }
      else if (x.plCard) card.open(Object.fromEntries(new URLSearchParams(x.plCard)));
      else if (x.plFly) { const o = st.d.radar[Number(x.plFly)]; if (o) card.open({ v: o.v, d: o.d, o: o.o }); }
      else if ('plLater' in x) { card.cancel(); paint(); }
      else if (x.plItem) {
        const L = listOf(x.plItem) || [];
        if (L.length === 1) card.open({ e: L[0].id });
        else root().querySelector(`[data-pl-row="${x.plItem}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else if (x.plDone) { const L = listOf(x.plDone) || []; run(() => api('/pult/done', { body: { ids: L.map((e) => e.id) } })); }
      else if (x.plKind) flip(st.off, x.plKind, 'off');
      else if (x.plOff) flip(st.off, x.plOff, 'off');
      else if (x.plMove) flip(st.moves, x.plMove, 'moves');
      else if (x.plLead) flip(st.leads, x.plLead, 'leads');
      else if (x.plTalk) { st.sel = x.plTalk; st.talk = null; paint(); loadTalk(); }
      else if (x.plOrder) order(st.sel, { order: x.plOrder }, tr(ORDERS.find(([k]) => k === x.plOrder)[1]));
      else if ('plUndo' in x) { st.order = null; paint(); }
      else if ('plSelf' in x) ctx.openChat({ key: st.sel });
      else if ('plCopy' in x) copyLetter(b);
      else if (x.plChat) ctx.openChat({ key: x.plChat });
      else if (x.plReqOpen) ctx.openRequest(Number(x.plReqOpen));
      else if (x.plDealOpen) ctx.openDeal(Number(x.plDealOpen));
      else if (x.plCar) ctx.openVehicle(x.plCar);
      else if (x.plView) { st.view = x.plView; keep.set('view', st.view); paint(); }
      else if (x.plAct) { const [id, act, ...v] = x.plAct.split(':'); decided(Number(id), act, v.join(':')); }
      else return b.type === 'button';
      return true;
    }
    /** Группа и указание, которое сейчас стоит в поле */
    async function copyLetter(b) {
      const area = b.closest('.pl-form').querySelector('.pl-letter');
      try { await navigator.clipboard.writeText(area.value); } catch { area.select(); document.execCommand?.('copy'); }
      st.copied = true;
      paint();
      setTimeout(() => { st.copied = false; paint(); }, 2500);
    }
    const groupOf = (f) => { const g = st.phone.groups.find((i) => i.id === f.dataset.plGroup) || {}; return { id: g.id, subject: g.subject, size: g.size, rule: f.elements.rule.value.trim() }; };

    function onChange(event) {
      if (!event.target.matches?.('section.pult [data-pl-backup]')) return;
      const key = event.target.value;
      event.target.blur();
      run(() => api('/pult/card', { body: { backup: key } }), tr('Сохранено'));
    }
    document.addEventListener('change', onChange);

    function onSubmit(event) {
      const f = event.target;
      if (!f.closest?.('.pult')) return false;
      event.preventDefault();
      if (f.dataset.dkOwn) desk.submit(f);
      else if (f.dataset.plReq) {
        const way = f.dataset.plReq;
        const body = Object.fromEntries(new FormData(f));
        st.draft[way] = body;
        document.activeElement?.blur();
        run(async () => { st.d.autopilot = await api('/autopilot', { body: { way, requisites: body } }); st.qr = st.d.autopilot.qrSum; delete st.draft[way]; st.drawn.modules = ''; }, tr('Реквизиты сохранены'));
      } else if ('plNosale' in f.dataset) {
        const stopSale = Object.fromEntries(new FormData(f));
        // «Пока не сниму» — без даты
        const open = event.submitter?.name === 'open';
        if (open) stopSale.until = null;
        document.activeElement?.blur();
        run(async () => { st.d.autopilot = await api('/autopilot', { body: { stopSale } }); st.drawn.park = ''; }, open ? tr('Больше не предлагаем, пока не снимете запрет') : tr('Больше не предлагаем до этой даты'));
      } else if ('plFrom' in f.dataset) {
        const expenseFrom = Number(f.elements.from.value);
        document.activeElement?.blur();
        run(async () => { st.d.autopilot = await api('/autopilot', { body: { expenseFrom } }); st.form = null; st.drawn.modules = ''; }, tr('Сохранено'));
      } else if ('plPair' in f.dataset) {
        const number = f.elements.phone.value;
        document.activeElement?.blur();
        setPhone({ pair: number });
      } else if (f.dataset.plGroup) {
        const group = groupOf(f);
        document.activeElement?.blur();
        setPhone({ group }, tr('Указание сохранено'));
      } else if ('plSay' in f.dataset) {
        const text = f.elements.text.value.trim();
        if (text && st.sel && !st.order) { order(st.sel, { text }, text); f.reset(); }
      } else if (f.dataset.plOwn) {
        const v = f.elements.v.value.trim();
        const e = [...st.d.reds, ...st.d.yellow.flatMap((g) => g.items)].find((r) => r.id === Number(f.dataset.plOwn));
        if (v && e) { f.elements.v.blur(); decided(e.id, e.data.own, `own:${v}`); }
      }
      return true;
    }
    const card = window.STAFF_PULT_CARD.create({
      api, esc, ago, hm, say, changed: () => load(), cars: () => [...(st.d?.fleet || [])].sort((a, b) => a.model.localeCompare(b.model)),
      openChat: ctx.openChat, openRequest: ctx.openRequest, openDeal: ctx.openDeal, openVehicle: ctx.openVehicle, openOp: ctx.openOp
    });
    W.connect(api, () => { if (root()) paint(); card.again(); });
    return { load, render, onClick, onSubmit, formOpen: () => st.form === 'pay' };
  }

  window.STAFF_PULT = { create };
})();
