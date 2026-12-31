/*
 * «🧭 Пульт» — диспетчерский экран (решение владельца 01.01.2027): только владелец и админ.
 * Сверху — нужна ли помощь и модули: у каждого своя кнопка «Автопилот»; нет данных — кнопка не включается и видно, чего не хватает.
 * Ниже — радар с живым центром, кто пишет прямо сейчас, что нужно от человека, движение по заявкам и броням,
 * курьеры, две недели вперёд и весь парк. Считает сервер (/pult); экран обновляет себя сам раз в 15 секунд.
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
    receipts: ['Расходы и деньги на руках', 'Чек становится расходом, видно, кто кому передал деньги'],
    contract: ['Договор PDF', 'После брони бот присылает договор, просит паспорт и права и проверяет их. Работает вместе с «Оплатой и бронью»'],
    couriers: ['Курьеры', 'Бот ставит задания в группе и ждёт подтверждения'],
    phone: ['Рабочий телефон', 'Бот отвечает на втором номере и в группах'],
    print: ['Печать договоров', 'Утром принтер печатает договоры на день']
  };
  const MISSING = {
    building: 'собираем', requisites: 'нужны реквизиты', telegram: 'привяжите Telegram: «Настройки» → «Отчёты»', phone: 'нужно подключить телефон', printer: 'нужна модель принтера', pdf: 'на сервере нет печати в PDF',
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
    here: '<circle cx="12" cy="7" r="4"/><path d="M4 21c0-5 4-7 8-7s8 2 8 7"/>', late: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/>', tax: '<path d="M6 3h8l4 4v14H6zM9 12h6M9 16h6"/>',
    repair: '<path d="M14 6a4 4 0 0 0 5 5l2 2-7 7-2-2-6-6-3-3 4-4 3 3 3-3z"/>', trouble: '<path d="M12 3l10 18H2zM12 10v5M12 18v.5"/>'
  };
  const COLOUR = { here: 'var(--p-or)', late: 'var(--p-red)', tax: 'var(--p-red)', repair: 'var(--p-yel)', trouble: 'var(--p-red)' };
  const svg = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k] || ICON.late}</svg>`;
  const keep = {
    get(k, d) { try { return JSON.parse(localStorage.getItem(`jm_pult_${k}`)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(`jm_pult_${k}`, JSON.stringify(v)); } catch { /* память браузера закрыта */ } }
  };

  function create(ctx) {
    const { api, esc } = ctx;
    const tr = (text, vars) => window.trRu(text, vars);
    const st = {
      d: null, asked: 0, okAt: 0, loading: false, msg: '', busy: '', drawn: {}, drift: 0, sel: null, talk: null, fly: null, pick: null, form: null, draft: {},
      off: new Set(keep.get('off', [])), view: keep.get('view', 'day'), moves: new Set(keep.get('moves', [])), order: null,
      phone: null, phoneAt: 0
    };
    const root = () => document.querySelector('.pult');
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
    const photo = (v) => { const src = st.d.photos[v.model]; return src ? `<img src="${esc(ctx.photo(src))}" alt="" loading="lazy">` : '<i class="pl-nophoto"></i>'; };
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
      return `<div class="pl-mods">${st.d.autopilot.modules.map((m) => {
        const [name, what] = MODULES[m.key] || [m.key, ''];
        const lack = m.missing.map((k) => tr(MISSING[k] || k)).join(', ');
        const state = m.working ? tr('автопилот') : m.on ? tr('остановлен') : m.missing.length ? lack : tr('ручной режим, готов к включению');
        const cls = m.working ? 'on' : m.missing.length ? 'wait' : 'man';
        return `<article class="pl-mod is-${cls}"><b>${esc(tr(name))}</b><p>${esc(tr(what))}</p><span class="pl-lamp">${esc(state)}</span>
          <div class="pl-modb"><button type="button" role="switch" aria-checked="${m.on}" data-pl-mod="${m.key}"${(!m.on && m.missing.length) || st.busy ? ' disabled' : ''} aria-label="${esc(`${tr('Автопилот')}: ${tr(name)}`)}"><i></i>${esc(tr('Автопилот'))}</button>
          ${m.key === 'pay' ? btn('data-pl-form="pay"', tr('Реквизиты')) : ''}${m.key === 'alerts' ? btn('data-pl-form="who"', tr('Кому')) : ''}${m.key === 'staff' ? btn('data-pl-form="people"', tr('Языки')) : ''}${m.key === 'phone' ? btn('data-pl-form="phone"', tr(m.missing.includes('phone') ? 'Подключить' : 'Телефон и группы'), m.missing.includes('phone') ? 'pl-go' : '') : ''}</div></article>`;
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
    const GSTATE = { ask: 'ждёт вашего решения', new: 'бот пока читает', on: 'бот отвечает', off: 'бот молчит' };
    function phone() {
      const p = st.phone;
      if (!p) return `<div class="pl-form"><p class="pl-dim">${esc(tr('Загружаю…'))}</p></div>`;
      const steps = ['На рабочем телефоне откройте WhatsApp, затем «Настройки» или меню ⋮ → «Связанные устройства» → «Привязка устройства».', 'Наведите камеру на этот код.', 'Подождите минуту: телефон появится здесь сам.'];
      const wait = !p.reachable ? 'Телефонный модуль ещё запускается. Подождите минуту.' : 'Код готовится…';
      const link = `<div class="pl-link"><div class="pl-qr">${p.qr ? `<img src="${esc(p.qr)}" alt="${esc(tr('Код для привязки телефона'))}">` : `<p>${esc(tr(wait))}</p>`}</div>
        <div><ol>${steps.map((s) => `<li>${esc(tr(s))}</li>`).join('')}</ol>
          <p>${esc(tr('Нужен рабочий телефон, на который пишут клиенты и сотрудники, а не номер бота. Сначала бот только читает и запоминает. Отвечать начнёт, когда вы включите «Автопилот».'))}</p>
          ${p.code ? `<p>${esc(tr('Введите этот код на телефоне: «Связать по номеру телефона»'))}</p><b class="pl-code">${esc(String(p.code).replace(/^(.{4})(.{4})$/, '$1-$2'))}</b>`
    : `<form class="pl-own" data-pl-pair data-nodraft><input name="phone" inputmode="tel" autocomplete="off" placeholder="${esc(tr('Без камеры: номер телефона с кодом страны'))}" aria-label="${esc(tr('Номер рабочего телефона'))}"><button type="submit"${p.qr ? '' : ' disabled'}>${esc(tr('Получить код'))}</button></form>`}</div></div>`;
      const on = st.d.autopilot.modules.find((m) => m.key === 'phone')?.working;
      const line = p.linked ? `<div class="pl-link is-on"><div><b>${esc(p.me?.name || tr('Рабочий телефон'))} …${esc(p.me?.tail || '')}</b> <span class="${p.connected ? 'is-ok' : 'is-bad'}">${esc(tr(p.connected ? 'на связи' : 'нет связи'))}</span>
          <p>${esc(tr(on ? 'Бот отвечает. Если ответить с телефона самому, в этом разговоре бот молчит 20 минут.' : 'Бот читает и запоминает, никому не пишет. Отвечать начнёт, когда вы включите «Автопилот».'))}</p></div>
          ${btn('data-pl-unlink', tr('Отвязать'))}</div>` : link;
      const group = (g) => `<form class="pl-group is-${g.state}" data-pl-group="${esc(g.id)}" data-nodraft><div><b>${esc(g.subject || tr('Без названия'))}</b><span class="pl-dim">${esc([g.size ? tr('людей: {n}', { n: g.size }) : '', tr(GSTATE[g.state])].filter(Boolean).join(', '))}</span></div>
          ${g.about ? `<p>${esc(g.about)}</p>` : ''}
          <label>${esc(tr('Как отвечать'))}<textarea name="rule" maxlength="600" rows="2">${esc(g.rule)}</textarea></label>
          <div class="pl-seg"><button type="button" data-pl-gset="on" aria-pressed="${g.state === 'on'}">${esc(tr('Отвечать'))}</button><button type="button" data-pl-gset="off" aria-pressed="${g.state === 'off'}">${esc(tr('Молчать'))}</button><button type="submit">${esc(tr('Сохранить указание'))}</button></div></form>`;
      return `<div class="pl-form"><h4>${esc(tr('Рабочий телефон'))}</h4>${line}${p.linked && p.groups.length ? `<h4>${esc(tr('Группы на этом телефоне'))}: ${p.groups.length}</h4><div class="pl-groups">${p.groups.map(group).join('')}</div>` : ''}
        ${p.linked && p.own ? `<p class="pl-dim">${esc(tr('Группы, где уже есть номер бота, этот телефон не трогает: {n}.', { n: p.own }))}</p>` : ''}</div>`;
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
      if (st.form !== 'pay') return '';
      const r = st.d.autopilot.requisites;
      const val = (way, k) => esc(st.draft[way]?.[k] ?? r[way]?.[k] ?? '');
      const field = (way, k, label, more = '') => `<label>${esc(tr(label))}<input name="${k}" value="${val(way, k)}" autocomplete="off" ${more}></label>`;
      const box = (way, title, fields) => `<form class="pl-req" data-pl-req="${way}" data-nodraft autocomplete="off"><h4>${esc(tr(title))}<span>${r[way] ? esc(tr('внесены')) : ''}</span></h4>${fields}<button type="submit" class="pl-go">${esc(tr('Сохранить'))}</button></form>`;
      return `<div class="pl-form"><p>${esc(tr('Эти данные бот отправляет клиентам. Хранятся только на сервере; о каждой правке сразу узнают владелец и админы.'))}</p><div class="pl-reqs">
        ${box('thb', 'Тайский счёт', field('thb', 'bank', 'Банк') + field('thb', 'account', 'Номер счёта', 'inputmode="numeric"') + field('thb', 'promptpay', 'PromptPay (телефон или номер)', 'inputmode="numeric"') + field('thb', 'name', 'Имя получателя'))}
        ${box('rub', 'Рубли', field('rub', 'bank', 'Банк') + field('rub', 'card', 'Номер карты', 'inputmode="numeric"') + field('rub', 'phone', 'Телефон для СБП', 'inputmode="tel"') + field('rub', 'name', 'Имя получателя') + field('rub', 'rate', 'Свой курс: рублей за 1 ฿ (пусто – по курсу банка)', 'inputmode="decimal"'))}
        ${box('usdt', 'USDT', `<label>${esc(tr('Сеть'))}<select name="network">${st.d.autopilot.networks.map((n) => `<option${(st.draft.usdt?.network ?? r.usdt?.network) === n ? ' selected' : ''}>${n}</option>`).join('')}</select></label>${field('usdt', 'address', 'Адрес кошелька')}${field('usdt', 'rate', 'Свой курс: ฿ за 1 USDT (пусто – по рынку)', 'inputmode="decimal"')}`)}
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
    const DIR = { in: 'возврат', out: 'выдача', doc: 'налог и ОСАГО до', svc: 'сервис до' };
    function scope() {
      const list = layout();
      const shown = list.find((b) => b.i === st.fly) || list.find((b) => b.bad) || list[0] || null;
      st.fly = shown ? shown.i : null;
      const marks = list.map((b) => {
        const t = `${full(b.car)}: ${tr(DIR[b.d])} ${day(b.o)}`;
        return `<button type="button" class="pl-blip is-${b.d}${b.label ? '' : ' is-dot'}${b.bad ? ' is-bad' : b.o === 0 && !['doc', 'svc'].includes(b.d) ? ' is-soon' : ''}" style="left:${(50 + b.x).toFixed(1)}%;top:${(50 - b.y).toFixed(1)}%" data-pl-fly="${b.i}" title="${esc(t)}" aria-label="${esc(t)}" aria-pressed="${b.i === st.fly}"><i></i>${b.label ? `<span>${esc(b.label)}</span>` : ''}</button>`;
      }).join('');
      const c = st.d.centre;
      const toks = c.slice(0, 7).map((x, i) => {
        const a = (-90 + i * 360 / Math.min(7, c.length)) * Math.PI / 180;
        return `<button type="button" class="pl-tok${['here', 'late', 'trouble'].includes(x.kind) ? ' is-hot' : ''}" style="--c:${COLOUR[x.kind]};left:${(50 + Math.cos(a) * 32).toFixed(1)}%;top:${(50 + Math.sin(a) * 32).toFixed(1)}%" data-pl-item="c:${i}" title="${esc(x.title)}" aria-label="${esc(x.title)}">${svg(x.kind)}</button>`;
      }).join('');
      return `<div class="pl-scope"><div class="pl-glass"><div class="pl-sweep"></div></div>
        <svg class="pl-rings" viewBox="0 0 200 200" aria-hidden="true"><g fill="none" stroke="#ff8a1f" stroke-opacity=".34" stroke-width=".5"><circle cx="100" cy="100" r="58"/><circle cx="100" cy="100" r="78"/><circle cx="100" cy="100" r="90"/><circle cx="100" cy="100" r="99.6"/><path d="M100 0V74M78 116L18 160M122 116L182 160" stroke-dasharray="2 2"/></g>
        <g fill="#d5a578" font-size="5" text-anchor="middle"><text x="100" y="48">${esc(tr('сегодня'))}</text><text x="100" y="28">${esc(tr('завтра'))}</text><text x="100" y="15.500">${esc(tr('неделя'))}</text><text x="100" y="6">${esc(tr('месяц'))}</text></g></svg>
        <span class="pl-side" style="left:0">${esc(tr('Садятся: возвраты'))}</span><span class="pl-side" style="right:0">${esc(tr('Взлетают: выдачи'))}</span><span class="pl-side is-low">${esc(tr('Документы и сервис'))}</span>
        <div class="pl-core"><b>${c.length || '✓'}</b>${toks}</div>${marks}</div>${near(list)}${flyCard(shown)}`;
    }
    /** На телефоне подписи не помещаются — тот же список словами */
    function near() {
      const row = (title, f) => { const L = st.d.radar.filter(f).map((b) => full(car(b.v))); return L.length ? `<div><b>${esc(tr(title))}</b><span>${esc(L.join(', '))}</span></div>` : ''; };
      return `<div class="pl-near">${row('Сегодня вернут', (b) => b.d === 'in' && b.o === 0)}${row('Сегодня берут', (b) => b.d === 'out' && b.o === 0)}${row('Завтра вернут', (b) => b.d === 'in' && b.o === 1)}${row('Завтра берут', (b) => b.d === 'out' && b.o === 1)}</div>`;
    }
    function flyCard(b) {
      if (!b) return `<p class="pl-dim">${esc(tr('На радаре пусто.'))}</p>`;
      const v = b.car;
      const facts = [[`${tr(DIR[b.d])} ${day(b.o)}`, '']];
      if (b.bad) facts.push([tr('в эти дни занята другим клиентом'), 'bad']);
      if (b.d === 'in') { const n = v.segs.filter((s) => s.k === 'b' && s.a >= b.o).sort((x, y) => x.a - y.a)[0]; if (n) facts.push([`${tr('следующая выдача')} ${day(n.a)}`, n.a - b.o < 1 ? 'warn' : '']); }
      if (v.tax !== null && v.tax <= 30 && b.d !== 'doc') facts.push([v.tax < 0 ? tr('налог и ОСАГО истекли') : `${tr('налог и ОСАГО до')} ${day(v.tax)}`, v.tax < 0 ? 'bad' : 'warn']);
      return carCard(v, facts);
    }
    const carCard = (v, facts) => `<div class="pl-card">${photo(v)}<div><b>${esc(full(v))}</b><span class="pl-dim">${esc(tr(SHORT[v.group]))}</span></div>
      <div class="pl-facts">${facts.map(([t, c]) => `<span class="${c}">${esc(t)}</span>`).join('')}</div><div class="pl-acts">${btn(`data-pl-car="${esc(v.plate)}"`, tr('Открыть карточку'))}</div></div>`;

    /** Что в центре: не уйдёт, пока не закрыто */
    function centre() {
      if (!st.d.centre.length) return `<p class="pl-dim">${esc(tr('Пусто: никто не ждёт, сроки в порядке.'))}</p>`;
      return st.d.centre.map((x, i) => `<div style="--c:${COLOUR[x.kind]}">${svg(x.kind)}<span><b>${esc(x.title)}</b><span class="pl-dim">${esc(x.items.map((e) => e.name).join(', '))}</span></span>${btn(`data-pl-item="c:${i}"`, tr('Открыть'))}${btn(`data-pl-done="c:${i}"`, tr('Принял'))}</div>`).join('');
    }

    /* ------------------------------------------------------------ Кто пишет */

    const waitText = (c) => (c.wait === 'client' ? tr('ждёт ответа {t}', { t: ago(c.since) }) : ago(c.at || c.since));
    function flow() {
      const all = st.d.talks;
      const L = all.filter((c) => !st.off.has(c.kind));
      const seg = Object.entries(KINDS).map(([k, t]) => `<button type="button" data-pl-kind="${k}" aria-pressed="${!st.off.has(k)}">${esc(tr(t))} ${all.filter((c) => c.kind === k).length}</button>`).join('');
      const row = (c) => {
        const what = [c.today ? '' : c.tomorrow ? '' : c.from !== null && c.kind === 'client' && !c.issued ? day(c.from) : '', c.model, c.discount ? tr('просит скидку') : ''].filter(Boolean).join(', ') || c.text;
        const flag = c.today ? `<em class="is-today">${esc(tr('на сегодня'))}</em>` : c.tomorrow ? `<em>${esc(tr('на завтра'))}</em>` : '';
        const bar = c.step ? `<span class="pl-bar${c.step === 5 ? ' is-paid' : ''}" title="${esc(tr(STEPS[c.step]))}">${STEPS.map((_, k) => `<i class="${k <= c.step ? 'on' : ''}${k === c.step && c.step < 5 ? ' now' : ''}"></i>`).join('')}</span>` : `<span class="pl-dim">${esc(tr(KINDS[c.kind]))}</span>`;
        return `<button type="button" class="pl-row${c.today ? ' is-today' : ''}${c.wait === 'client' ? ' is-wait' : ''}" data-pl-talk="${esc(c.key)}" aria-pressed="${c.key === st.sel}"><b>${esc(c.name || tr('Без имени'))}</b><span>${flag}${esc(what)}</span>${bar}<small>${esc(waitText(c))}</small></button>`;
      };
      return `<div class="pl-seg">${seg}</div><div class="pl-rows">${L.map(row).join('') || `<p class="pl-dim">${esc(tr('За сутки никто не писал.'))}</p>`}</div>`;
    }

    function talkHead() {
      const c = st.d.talks.find((x) => x.key === st.sel);
      if (!c) return '';
      return `<h4>${esc(c.name || tr('Без имени'))}<span>${esc([c.line === 'work' ? tr('рабочий телефон') : c.channel === 'whatsapp' ? 'WhatsApp' : 'Telegram', c.step ? tr(STEPS[c.step]) : c.role, c.held ? tr('ведёт человек') : ''].filter(Boolean).join(', '))}</span></h4>`;
    }
    function talkBody() {
      const t = st.talk;
      const c = st.d.talks.find((x) => x.key === st.sel);
      if (!c) return `<p class="pl-dim">${esc(tr('Нажмите на строку: здесь откроется переписка.'))}</p>`;
      const list = t && t.key === st.sel ? t.messages.slice(-6) : null;
      const said = list ? list.map((m) => `<div class="pl-msg${m.who === 'client' ? '' : m.who === 'system' ? ' is-sys' : ' is-me'}">${esc(String(m.text || (m.media ? tr('вложение') : '')).slice(0, 600))}<small>${esc(hm(Date.parse(m.at)))}</small></div>`).join('') : `<p class="pl-dim">${esc(tr('Загружаю…'))}</p>`;
      const o = st.order;
      const pend = o && o.key === st.sel ? `<div class="pl-msg is-me is-order">${esc(o.title)}<small>${esc(o.left > 0 ? tr('бот напишет через {n} с', { n: o.left }) : tr('отправляю…'))}</small></div>${o.left > 0 ? btn('data-pl-undo', tr('Отменить')) : ''}` : '';
      const cmds = `<div class="pl-cmds">${c.kind === 'client' ? ORDERS.map(([k, t2]) => btn(`data-pl-order="${k}"${o ? ' disabled' : ''}`, tr(t2))).join('') : ''}${btn('data-pl-self', tr('Отвечу сам'))}${c.requestId ? btn(`data-pl-req-open="${c.requestId}"`, tr('Заявка {n}', { n: c.requestId })) : ''}</div>`;
      return said + pend + cmds;
    }

    /* ------------------------------------------------------------ Нужны вы */

    function help() {
      const card = (e, i) => {
        const alt = e.data?.instead || [];
        // вопрос клиента виден сразу, без открытия переписки
        const said = e.kind === 'clash' ? null : st.d.talks.find((c) => (e.chat && c.key === e.chat) || (e.request && c.requestId === e.request));
        return `<article class="pl-al"><b>${esc(e.title)}</b><p>${esc(e.text)}</p>${said?.wait === 'client' && said.text ? `<p class="pl-quote">«${esc(said.text.slice(0, 220))}»</p>` : ''}<div class="pl-acts">${alt.length && e.kind === 'clash' ? btn(`data-pl-car="${esc(e.plate)}"`, tr('Открыть технику'), 'pl-go') : ''}${e.chat ? btn(`data-pl-chat="${esc(e.chat)}"`, tr('Переписка'), 'pl-go') : ''}${e.request ? btn(`data-pl-req-open="${e.request}"`, tr('Заявка {n}', { n: e.request })) : ''}${decide(e)}${e.data?.acts ? '' : btn(`data-pl-done="r:${i}"`, tr('Принял'))}</div>${e.data?.own ? ownForm(e) : ''}</article>`;
      };
      const reds = st.d.reds.map(card).join('') || `<p class="pl-none">${esc(tr('Красного нет.'))}</p>`;
      // Вопрос, на который бот не знает ответа, деньги, которые не сошлись, новая группа: есть кнопки – решаем прямо здесь
      const own = (e) => ['staff_ask', 'cash'].includes(e.kind) || Boolean(e.data?.acts?.length);
      const asks = st.d.yellow.flatMap((g) => g.items).filter(own).map((e) => card(e, 0).replace('class="pl-al"', 'class="pl-al is-y"')).join('');
      const yel = asks + st.d.yellow.map((g, i) => (g.items.every(own) ? '' : `<article class="pl-al is-y"><b>${esc(g.items.length > 1 ? `${g.title}: ${g.items.length}` : g.title)}</b><p>${esc(g.items.map((e) => (['today', 'group', 'receipt'].includes(e.kind) ? `${e.title}. ${e.text}` : e.name)).join(', '))}</p><div class="pl-acts">${btn(`data-pl-done="y:${i}"`, tr('Принял'))}</div></article>`)).join('');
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
        const open = [m.chat ? btn(`data-pl-chat="${esc(m.chat)}"`, tr('Переписка')) : '', m.dealId ? btn(`data-pl-deal-open="${m.dealId}"`, m.num ? tr('Бронь {n}', { n: m.num }) : tr('Бронь')) : '', m.requestId ? btn(`data-pl-req-open="${m.requestId}"`, tr('Заявка {n}', { n: m.requestId })) : ''].join('');
        return `<article class="pl-mv is-${s}"><b class="${m.from === 0 ? 'is-today' : ''}">${esc(day(m.from))}</b><span><b>${esc([m.model === 'Question' ? tr('Вопрос') : m.model, m.plate].filter(Boolean).join(' ') || tr('модель не выбрана'))}</b>${esc(m.name)}</span><span>${esc(marks.join(', '))}</span><span class="pl-word"><b>${esc(word)}</b>${esc(m.text.slice(0, 110))}</span><span class="pl-acts">${open}</span></article>`;
      };
      return `<div class="pl-seg">${seg}</div><div class="pl-mvs">${L.map(row).join('') || `<p class="pl-dim">${esc(tr('Здесь пусто.'))}</p>`}</div>`;
    }

    /* ------------------------------------------------------------ Курьеры */

    function couriers() {
      const { people, tasks } = st.d.couriers;
      const who = people.map((p) => `<article class="pl-man${p.shift ? ' is-on' : ''}"><b>${esc(p.name || tr('Имя не записано'))}</b><span>${esc(p.shift ? tr('на смене') : tr('сегодня не писал'))}</span><small>${esc([p.at ? tr('был на связи {t} назад', { t: ago(p.at) }) : '', p.tasks.length ? tr('заданий: {n}', { n: p.tasks.length }) : tr('свободен')].filter(Boolean).join(', '))}</small></article>`).join('');
      const list = tasks.map((t) => `<article class="pl-al ${t.nobody ? '' : 'is-y'}"><b>${esc(t.task === 'change' ? tr('Поменять {a} на {b}', { a: `${t.model} ${t.plate}`, b: `${t.modelTo || ''} ${t.plateTo || ''}` }) : tr('Забрать {a}', { a: `${t.model} ${t.plate}` }))}</b><p>${esc([t.time, ...(t.money || []), t.helmets].filter(Boolean).join(', '))}</p><p>${esc(t.nobody ? tr('никто не взял') : tr('назначены: {n}', { n: t.who.join(', ') }))}</p></article>`).join('');
      return `<div class="pl-men">${who || `<p class="pl-dim">${esc(tr('Курьеров в «Доступах» нет.'))}</p>`}</div>${list || `<p class="pl-dim">${esc(tr('Открытых заданий нет.'))}</p>`}`;
    }

    /* ------------------------------------------------------------ Договоры на сегодня и завтра */

    const PAPERS = { ok: 'документы есть', wait: 'ждём', bad: 'не подходят', look: 'проверьте' };
    function contracts() {
      const list = st.d.contracts || [];
      if (!list.some((x) => x.items.length)) return `<p class="pl-dim">${esc(tr('Сегодня и завтра выдач нет.'))}</p>`;
      return list.map((x, i) => {
        if (!x.items.length) return '';
        const ready = x.items.filter((c) => c.docId).length;
        const row = (c) => {
          const papers = c.papers ? `<em class="is-${c.papers}">${esc(tr(PAPERS[c.papers]))}${c.why ? `: ${esc(c.why.split(', ').map((w) => tr(w)).join(', '))}` : ''}</em>` : '';
          const link = c.docId ? `<a class="pl-btn" href="/api/staff/docs/pdf?id=${c.docId}" target="_blank" rel="noopener">${esc(c.num)}</a>` : c.dealId ? btn(`data-pl-deal-open="${c.dealId}"`, tr('Бронь')) : '';
          return `<article class="pl-ct${c.docId ? '' : ' is-no'}"><b>${esc(c.model)} <span>${esc(c.plate)}</span></b><span>${c.docId ? papers : `<em class="is-wait">${esc(tr('договора нет'))}</em>`}</span>${link}</article>`;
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
        const li = (id, o, out) => { const v = car(id); return v ? `<li class="${out && v.segs.some((s) => s.x && s.a === o) ? 'x' : ''}">${esc(v.model)}<b>${esc(v.plate)}</b></li>` : ''; };
        return `${seg}<div class="pl-days">${st.d.days.map((x) => `<article class="pl-d${we(x.o) ? ' is-we' : ''}"><b>${dateOf(x.o).getUTCDate()}<small>${esc(wd(x.o))}</small></b><ul><li class="h">${esc(tr('Сдают {n}', { n: x.back.length }))}</li>${x.back.map((i) => li(i, x.o)).join('')}</ul><ul class="out"><li class="h">${esc(tr('Берут {n}', { n: x.out.length }))}</li>${x.out.map((i) => li(i, x.o, true)).join('')}</ul>
          <div class="fr"><span>${esc(tr('Свободно'))}</span>${Object.entries(TYPES).map(([k, t]) => `<span>${esc(tr(t).toLowerCase())} <b>${x.free[k] || 0}</b></span>`).join('')}</div></article>`).join('')}</div>`;
      }
      const N = st.d.days.length;
      const bar = (s) => { const a = Math.max(0, s.a), b = Math.min(N, s.b === null ? N : Math.max(s.b, s.a + 0.5)); return b > 0 && a < N ? `<i class="${s.k}${s.x ? ' x' : ''}" style="left:${(a / N * 100).toFixed(2)}%;width:${(Math.max(0.4, b - a) / N * 100).toFixed(2)}%" title="${esc(`${day(s.a)} – ${s.b === null ? '…' : day(s.b)}`)}"></i>` : ''; };
      return `${seg}<div class="pl-gw" tabindex="0" role="region" aria-label="${esc(tr('Календарь по технике'))}"><div class="pl-gt" style="--n:${N}"><div class="hd nm">${esc(tr('Техника'))}</div>${st.d.days.map((x) => `<div class="hd">${dateOf(x.o).getUTCDate()} ${esc(wd(x.o))}</div>`).join('')}
        ${Object.entries(TYPES).map(([k, t]) => `<div class="nm ty">${esc(tr(t))}</div><div class="ln"></div>${st.d.fleet.filter((v) => v.type === k).sort((a, b) => a.model.localeCompare(b.model)).map((v) => `<div class="nm">${esc(v.model)} <b>${esc(v.plate)}</b></div><div class="ln">${v.segs.map(bar).join('')}</div>`).join('')}`).join('')}</div></div>
        <p class="pl-legend"><span><i class="r"></i>${esc(tr('аренда'))}</span><span><i class="b"></i>${esc(tr('бронь'))}</span><span><i class="s"></i>${esc(tr('сервис'))}</span><span><i class="x"></i>${esc(tr('два клиента'))}</span></p>`;
    }

    const carNote = (v) => (v.group === 'fix' ? (v.repair === null ? tr('срок не указан') : v.late ? tr('обещали {d}', { d: day(v.repair) }) : tr('до {d}', { d: day(v.repair) }))
      : v.group === 'rent' ? (v.until === null ? tr('срок не указан') : tr('до {d}', { d: day(v.until) })) : v.group === 'ask' ? (v.until !== null && v.until < 0 ? tr('ждали {d}', { d: day(v.until) }) : tr('выдача не записана'))
        : v.next !== null ? tr('выдача {d}', { d: day(v.next) }) : '');
    function park() {
      const F = st.d.fleet;
      const seg = Object.keys(GROUPS).map((k) => `<button type="button" data-pl-off="${k}" aria-pressed="${!st.off.has(k)}"><i class="is-${k}"></i>${esc(tr(SHORT[k]))} ${F.filter((v) => v.group === k).length}</button>`).join('')
        + Object.entries(TYPES).map(([k, t]) => `<button type="button" data-pl-off="${k}" aria-pressed="${!st.off.has(k)}">${esc(tr(t))} ${F.filter((v) => v.type === k).length}</button>`).join('');
      const picked = F.find((v) => v.plate === st.pick);
      const order = Object.keys(TYPES);
      return `<div class="pl-seg">${seg}</div>${picked ? carCard(picked, [[carNote(picked) || tr('свободна'), ''], ...(picked.tax !== null && picked.tax <= 30 ? [[picked.tax < 0 ? tr('налог и ОСАГО истекли') : `${tr('налог и ОСАГО до')} ${day(picked.tax)}`, picked.tax < 0 ? 'bad' : 'warn']] : [])]) : ''}
        ${Object.entries(GROUPS).map(([k, [t, sub]]) => {
          const L = F.filter((v) => v.group === k && !st.off.has(k) && !st.off.has(v.type)).sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || a.model.localeCompare(b.model));
          return L.length ? `<div class="pl-grp"><h4>${esc(tr(t))}: ${L.length}<span>${sub ? esc(tr(sub)) : ''}</span></h4><div class="pl-tiles">${L.map((v) => `<button type="button" class="pl-tile is-${k}" data-pl-pick="${esc(v.plate)}" aria-pressed="${v.plate === st.pick}">${esc(v.model)} <b>${esc(v.plate)}</b><small>${esc(carNote(v))}</small></button>`).join('')}</div></div>` : '';
        }).join('')}`;
    }

    function today() {
      const t = st.d.today;
      const li = (n, a, b) => `<div><b>${n}</b><span>${esc(a)}</span><span class="pl-dim">${esc(b)}</span></div>`;
      return li(t.pickups, tr('выдач впереди'), tr('уже выдали {n}', { n: t.done })) + li(t.returns, tr('возвратов впереди'), t.late ? tr('опаздывают {n}', { n: t.late }) : '')
        + li(t.receipts, tr('чеков от клиентов'), t.unchecked ? tr('ждут проверки {n}', { n: t.unchecked }) : t.receiptsThb ? money(t.receiptsThb) : '') + li(t.talks, tr('разговоров провёл бот'), tr('человеку отдал {n}', { n: t.handed }))
        + (t.cash ? `<div class="is-cash"><b>${esc(money(t.cash.total))}</b><span>${esc(tr('на руках у сотрудников'))}</span><span class="pl-dim">${esc(t.cash.people.map((p) => `${tr(p.name)} ${money(p.thb)}`).join(', '))}</span></div>` : '');
    }
    const log = () => st.d.log.filter((e) => e.level !== 'yellow' || e.by).slice(0, 40).map((e) => `<div><time>${esc(hm(Date.parse(e.at)))}</time><span>${esc(e.title)}${e.by ? `<small>${esc(e.by)}</small>` : ''}</span></div>`).join('') || `<p class="pl-dim">${esc(tr('Записей пока нет.'))}</p>`;

    /* ------------------------------------------------------------ Экран */

    const PARTS = { state: stateBar, modules, radar: scope, centre, flow, thead: talkHead, talk: talkBody, help, moves, couriers, contracts, calendar, park, today, log };
    function render() {
      st.drawn = {};
      setTimeout(paint, 0);
      const sec = (cls, title, part, sub = '') => `<section class="pl-${cls}"><h3>${esc(tr(title))}${sub ? `<span>${esc(tr(sub))}</span>` : ''}</h3><div data-pl-part="${part}"></div></section>`;
      return `<section class="pult"><p class="pl-note" data-pl-part="note" role="status"></p><div data-pl-part="state" aria-live="polite"></div><div data-pl-part="modules"></div>
        <div class="pl-desk">
          <section class="pl-radar"><h3>${esc(tr('Радар'))}<span>${esc(tr('возвраты и выдачи на неделю, документы на месяц'))}</span></h3><div data-pl-part="radar"></div><h3>${esc(tr('Сейчас в центре'))}<span>${esc(tr('не уйдёт, пока не закрыто'))}</span></h3><div class="pl-now" data-pl-part="centre"></div></section>
          <section class="pl-flow"><h3>${esc(tr('Кто пишет прямо сейчас'))}<span>${esc(tr('за сутки'))}</span></h3><div data-pl-part="flow"></div>
            <div class="pl-talk"><div data-pl-part="thead"></div><div data-pl-part="talk"></div><form class="pl-say" data-pl-say data-nodraft><input name="text" maxlength="600" autocomplete="off" aria-label="${esc(tr('Указание боту своими словами'))}" placeholder="${esc(tr('Своими словами: спроси, сколько их человек'))}"><button type="submit" class="pl-go">${esc(tr('Поручить боту'))}</button></form></div></section>
          <section class="pl-help" data-pl-part="help"></section>
          ${sec('men-box', 'Курьеры', 'couriers')}
          ${sec('today', 'Сегодня', 'today')}
          ${sec('ctr', 'Договоры', 'contracts', 'на сегодня и завтра')}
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
      if (part === 'help' && document.activeElement?.value && node.contains(document.activeElement)) return;
      st.drawn[part] = html;
      node.innerHTML = html;
    }
    function paint() {
      if (!root()) return;
      const lost = st.okAt && Date.now() - st.okAt > 60000;
      put('note', esc(st.msg || (lost ? tr('Нет связи, показано последнее') : '')));
      root().querySelector('[data-pl-say]').hidden = !st.d?.talks.some((c) => c.key === st.sel);
      if (!st.d) { put('state', `<p class="pl-dim">${esc(tr('Загружаю…'))}</p>`); return; }
      for (const [k, fn] of Object.entries(PARTS)) {
        // Пока вносят реквизиты, форму не перерисовываем
        if (k === 'modules' && st.drawn.modules && document.activeElement?.closest('.pl-form') && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) continue;
        put(k, fn());
      }
    }

    async function load() {
      if (st.loading) return;
      st.loading = true;
      st.asked = Date.now();
      try {
        const d = await api('/pult');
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
      bad_account: 'Проверьте номер счёта: 10–12 цифр', bank_required: 'Укажите банк', bad_promptpay: 'PromptPay: 10 цифр телефона или 13 цифр номера', name_required: 'Укажите имя получателя', bad_card: 'В номере карты опечатка',
      bad_phone: 'Телефон для СБП: 11 цифр, начиная с 7', bad_network: 'Выберите сеть', bad_address: 'В адресе кошелька опечатка', bad_rate: 'Курс похож на опечатку: проверьте число', gone: 'Уже решено',
      bad_phone_number: 'Проверьте номер: с кодом страны, например 66…', not_waiting_for_link: 'Код ещё готовится, попробуйте через несколько секунд', already_linked: 'Телефон уже привязан', wabot_unreachable: 'Телефонный модуль ещё запускается, попробуйте через минуту'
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
    const decided = (id, act, value) => run(async () => { const r = await api('/pult/act', { body: { id, act, value } }); if (r.text) say(r.text); });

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
    /** Открыть то, о чём событие: переписку, заявку, сделку или технику */
    function openItem(e) {
      if (!e) return;
      if (e.chat) ctx.openChat({ key: e.chat });
      else if (e.request) ctx.openRequest(e.request);
      else if (e.deal) ctx.openDeal(e.deal);
      else if (e.plate) ctx.openVehicle(e.plate);
    }
    const flip = (set, k, name) => { if (set.has(k)) set.delete(k); else set.add(k); keep.set(name, [...set]); paint(); };

    function onClick(event) {
      const b = event.target.closest('button');
      if (!b || !b.closest('.pult') || !st.d) return false;
      const x = b.dataset;
      if ('plStop' in x) post({ stop: !st.d.autopilot.stopped });
      else if (x.plMod) post({ module: x.plMod, on: b.getAttribute('aria-checked') !== 'true' });
      else if (x.plForm) { st.form = st.form === x.plForm ? null : x.plForm; st.drawn.modules = ''; paint(); if (st.form === 'phone') loadPhone(); }
      else if ('plUnlink' in x) { if (window.confirm(tr('Отвязать рабочий телефон? Бот перестанет читать его и отвечать.'))) setPhone({ logout: true }); }
      else if (x.plGset) { const f = b.closest('[data-pl-group]'); setPhone({ group: { ...groupOf(f), state: x.plGset } }); }
      else if (x.plLang) { const [key, lang] = x.plLang.split(':'); post({ person: key, lang }); }
      else if (x.plWho) { const r = st.d.autopilot.recipients; post({ recipients: r.includes(x.plWho) ? r.filter((i) => i !== x.plWho) : [...r, x.plWho] }); }
      else if (x.plFly) { st.fly = Number(x.plFly); paint(); }
      else if (x.plItem) {
        const L = listOf(x.plItem) || [];
        if (L.length === 1) openItem(L[0]);
        else if (L.length) { st.pick = L[0].plate; st.off.delete('fix'); paint(); root().querySelector('.pl-park')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      } else if (x.plDone) { const L = listOf(x.plDone) || []; run(() => api('/pult/done', { body: { ids: L.map((e) => e.id) } })); }
      else if (x.plKind) flip(st.off, x.plKind, 'off');
      else if (x.plOff) flip(st.off, x.plOff, 'off');
      else if (x.plMove) flip(st.moves, x.plMove, 'moves');
      else if (x.plTalk) { st.sel = x.plTalk; st.talk = null; paint(); loadTalk(); }
      else if (x.plOrder) order(st.sel, { order: x.plOrder }, tr(ORDERS.find(([k]) => k === x.plOrder)[1]));
      else if ('plUndo' in x) { st.order = null; paint(); }
      else if ('plSelf' in x) ctx.openChat({ key: st.sel });
      else if (x.plChat) ctx.openChat({ key: x.plChat });
      else if (x.plReqOpen) ctx.openRequest(Number(x.plReqOpen));
      else if (x.plDealOpen) ctx.openDeal(Number(x.plDealOpen));
      else if (x.plCar) ctx.openVehicle(x.plCar);
      else if (x.plView) { st.view = x.plView; keep.set('view', st.view); paint(); }
      else if (x.plPick) { st.pick = st.pick === x.plPick ? null : x.plPick; paint(); }
      else if (x.plAct) { const [id, act, ...v] = x.plAct.split(':'); decided(Number(id), act, v.join(':')); }
      else return b.type === 'button';
      return true;
    }
    /** Группа и указание, которое сейчас стоит в поле */
    const groupOf = (f) => { const g = st.phone.groups.find((i) => i.id === f.dataset.plGroup) || {}; return { id: g.id, subject: g.subject, size: g.size, rule: f.elements.rule.value.trim() }; };

    function onSubmit(event) {
      const f = event.target;
      if (!f.closest?.('.pult')) return false;
      event.preventDefault();
      if (f.dataset.plReq) {
        const way = f.dataset.plReq;
        const body = Object.fromEntries(new FormData(f));
        st.draft[way] = body;
        document.activeElement?.blur();
        run(async () => { st.d.autopilot = await api('/autopilot', { body: { way, requisites: body } }); delete st.draft[way]; st.drawn.modules = ''; }, tr('Реквизиты сохранены'));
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
    return { load, render, onClick, onSubmit, formOpen: () => st.form === 'pay' };
  }

  window.STAFF_PULT = { create };
})();
