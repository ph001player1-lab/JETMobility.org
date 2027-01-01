/*
 * 🧠 Обучение системы (решения владельца 25.12 и 26.12; сервер — server/src/learning.js, learningHistory.js, changes.js).
 * «Настройки → 🧠 Обучение», видят владелец и админ. Части:
 *  - Графики и лента: три графика ошибок и список «что поменяли и что это дало», номера связывают ленту с графиками;
 *  - Клиентский бот: диалоги с ошибкой по неделям, цель и последние ошибки;
 *  - По темам: чему код научился, а чему нет;
 *  - Словарь: чему научились сами; правило можно выключить и вернуть;
 *  - Ночная проверка: что в данных не похоже на правду;
 *  - Журнал ошибок: по неделям, по видам и последние с текстом отчёта;
 *  - Проверка версии: что показала самопроверка и как читали отчёты прежние версии.
 * Тексты — trRu (словари tr.<язык>.js), названия правил Аналитика — an.r.* (i18n).
 */
(function () {
  'use strict';

  const AREA = {
    report: 'Отчёт прочли неверно', author: 'Опечатка в отчёте', analyst: 'Решение Аналитика отменили', guess: 'Догадка Аналитика не подтвердилась',
    status: 'Статус машины был неверным', release: 'Исправили выкаткой', question: 'Вопрос людям не ушёл',
    desk: 'Решение ИИ-диспетчера отменили'
  };
  const TYPE = {
    kind: 'вид отчёта', plate: 'номер машины', dates: 'даты', rent: 'сумма аренды', deposit: 'залог', delivery: 'доставка', km: 'пробег', fuel: 'топливо',
    parts: 'машины по дням', ws: 'поправил человек при сверке', fix_dates: 'поправили даты', fix_client: 'поправили клиента', one_off: 'разовая правка данных',
    library: 'новая версия стала хуже читать отчёт', unclear: 'непонятный текст',
    ask_client: 'вопрос клиенту', ask_staff: 'вопрос сотруднику', reply: 'ответ клиенту', bot: 'разговор вернули боту', close: 'вопрос закрыли', move_same: 'перенос брони', ready: 'отметка «готова»',
    reply_risky: 'ответ с ценой или обещанием', move_other: 'перенос на другую модель', offer_other: 'другая модель клиенту', cancel_free: 'снятие брони', cancel_paid: 'снятие брони', power: 'мощный мотоцикл', event: 'оплата, скидка, документы'
  };
  const FIELD = { dFrom: 'дата начала', dTo: 'дата возврата', km: 'пробег', fuel: 'топливо', deposit: 'залог', rent: 'сумма аренды', delivery: 'доставка' };
  const KIND = {
    booking: 'бронь', cancel: 'отмена брони', issue: 'выдача', return: 'возврат', extension: 'продление', changed: 'замена', change_task: 'задача на замену', pickup_task: 'задача забрать',
    payment: 'оплата', note: 'заметка', service: 'сервис'
  };
  const STATUS = { free: 'свободна', rent: 'в аренде', reserve: 'бронь', service: 'в сервисе' };
  const SLOT = { M: 'сумма', D: 'дата', N: 'число', P: 'процент', T: 'время', car: 'номер машины' };
  const ODD = {
    two_rents: 'Одна машина в двух арендах сразу', same_client: 'Похоже, одна аренда записана на две машины', dates: 'Дата возврата раньше начала',
    days: 'Дней в отчёте не столько, сколько по датам', one_day: 'Один день, а сумма как за несколько', price_day: 'Цена за день в разы не такая, как обычно: лишний или пропущенный ноль', total: 'Итог не сходится с суммами отчёта',
    deposit: 'Вернули больше залога, чем взяли', km: 'Пробег сильно отличается', unknown: 'Номера нет в «Парке»', double: 'Одна и та же аренда записана дважды',
    money_day: 'Деньги за день: группа и бухгалтер расходятся', money_twice: 'Деньги за день: в группе вдвое больше, чем у бухгалтера',
    money_cur: 'Одна сумма в валюте записана дважды: бухгалтером и в группе',
    swap_quiet: 'Клиент вернул другую машину, а отчёта о замене нет', rent_over: 'За аренду машины инвестора записано больше, чем она стоит'
  };
  const MONEY = { revenue: 'доход', prepaid: 'предоплата', deposit: 'залог взяли', returned: 'залог вернули' };
  const PARTS = [['feed', 'Графики и лента'], ['bot', 'Клиентский бот'], ['topics', 'По темам'], ['dict', 'Словарь'], ['odd', 'Ночная проверка'], ['log', 'Журнал ошибок'], ['deploy', 'Проверка версии']];
  // Лента: чьё изменение и что оно дало
  const WHO = { code: 'правило в коде', analyst: 'правило Аналитика', self: 'выучил сам', version: 'новая версия' };
  const VERDICT = {
    helped: ['ok', '↓ помогло'], less: ['ok', '↓ стало меньше'], worse: ['bad', '↑ стало хуже'], more: ['mid', '↑ стало больше'], same: ['mid', 'без изменений'],
    look: ['mid', '? разобрать'], idle: ['mid', '— пока не пригодилось'], soon: ['mid', '… ещё считаем'], off: ['mid', 'выключено']
  };
  const TOPIC = {
    dates: 'Даты', plate: 'Номер машины', deposit: 'Залог', delivery: 'Доставка', rent: 'Сумма аренды', parts: 'Машины по дням', km: 'Пробег и топливо', kind: 'Вид отчёта'
  };
  const FEED_SHORT = 12;
  const BARS = 11;
  const STALE_MS = 5 * 60 * 1000;

  function create(ctx) {
    const { api, esc } = ctx;
    const tr = (s, p) => window.trRu(s, p);
    const st = { data: null, loading: false, failed: false, at: 0, part: 'feed', more: new Set(), busy: null, msg: '' };
    const locale = window.STAFF_LOCALE || 'ru-RU';
    const num = (n) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(n || 0);
    const fmtAt = new Intl.DateTimeFormat(locale, { timeZone: 'Asia/Bangkok', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const when = (iso) => (iso ? fmtAt.format(new Date(iso)) : '—');
    const ddmm = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '—');
    const full = (d) => (d ? `${ddmm(d)}.${d.slice(2, 4)}` : '—');
    const plus6 = (d) => new Date(Date.parse(`${d}T00:00:00Z`) + 6 * 86400000).toISOString().slice(0, 10);

    async function load() {
      st.loading = true;
      try {
        st.data = await api('/learning');
        st.failed = false;
        st.at = Date.now();
      } catch { st.failed = !st.data; }
      st.loading = false;
      ctx.rerender();
    }
    const ensure = () => { if (!st.loading && (!st.data || Date.now() - st.at > STALE_MS)) load(); };

    const car = (plate) => (plate && ctx.hasCar(plate) ? `<button type="button" class="lrn-link" data-lrn-car="${esc(plate)}">#${esc(plate)}</button>` : plate ? `<b>#${esc(plate)}</b>` : '');
    const deal = (id, no) => `<button type="button" class="lrn-link" data-lrn-deal="${Number(id)}">${esc(tr('аренда №{n}', { n: no }))}</button>`;
    /** «Показать отчёт»: текст сообщения группы */
    function report(x) {
      if (!x.text) return '';
      const open = st.more.has(`m${x.id}`);
      return ` <button type="button" class="lrn-link" data-lrn-more="m${x.id}" aria-expanded="${open}">${esc(tr(open ? 'скрыть отчёт' : 'показать отчёт'))}</button>${open ? `<pre class="lrn-text">${esc(x.text)}</pre>` : ''}`;
    }
    const table = (head, rows) => `<div class="an-table"><table>
      <thead><tr>${head.map((h) => `<th>${esc(tr(h))}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td${i ? ` data-l="${esc(tr(head[i]))}"` : ''}>${c}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div>`;
    const typeName = (e) => (['analyst', 'guess'].includes(e.area) ? ctx.ruleName(e.type) : tr(TYPE[e.type] || e.type));

    /* ---------------------------------------------------- Части */

    function weeks(d) {
      if (!d.weeks.length) return `<p class="muted">${esc(tr('Отчётов пока нет.'))}</p>`;
      return `<p class="muted jr-small">${esc(tr('Цель — чтобы число в столбце «на 100 отчётов» каждую неделю становилось меньше. Опечатки авторов в него не входят.'))}</p>
        ${table(['Неделя', 'Отчётов', 'Прочли неверно', 'На 100 отчётов', 'Опечатки авторов', 'Ошибки Аналитика', 'Статусы'], d.weeks.map((w, i) => [
    `${esc(ddmm(w.week))}–${esc(ddmm(plus6(w.week)))}${i ? '' : ` <span class="muted">${esc(tr('ещё идёт'))}</span>`}`, num(w.reports), num(w.wrong), `<b>${w.per100 == null ? '—' : num(w.per100)}</b>`, num(w.author), num(w.analyst + w.guess), num(w.status)
  ]))}`;
    }

    function types(d) {
      if (!d.types.length) return `<p class="ok-line">✅ ${esc(tr('Ошибок не записано'))}</p>`;
      return `<p class="muted jr-small">${esc(tr('«Уже читает верно» — сколько из этих отчётов код сейчас прочёл бы без ошибки. «Повторилось» — такая же строка попадалась ещё раз.'))}</p>
        ${table(['Ошибка', 'Всего', 'Уже читает верно', 'Повторилось', 'Последняя'], d.types.map((x) => [
    `${esc(tr(AREA[x.area] || x.area))}: ${esc(typeName(x))}`, num(x.n), x.area === 'report' ? num(x.cured) : '—', x.area === 'report' ? num(x.again) : '—', esc(ddmm(x.last))
  ]))}`;
    }

    /** «было → стало» словами: виды отчётов и статусы — не кодами */
    function changeOf(e) {
      if (e.area === 'release' || e.area === 'question') return e.now ? ` <small class="muted">${esc(e.now)}</small>` : '';
      const word = (v) => (!v ? null : e.type === 'kind' && KIND[v] ? tr(KIND[v]) : STATUS[v] ? tr(STATUS[v]) : v);
      const was = word(e.was);
      const now = word(e.now);
      // У статусов портал хранит только одну сторону: что было до сверки или какие даты поставили
      if (e.area === 'status') return was ? ` · ${esc(tr('в портале стояло: {s}', { s: was }))}` : now ? ` · <b>${esc(now)}</b>` : '';
      return was || now ? ` · <span class="lrn-was">${esc(was || tr('пусто'))}</span> → <b>${esc(now || tr('пусто'))}</b>` : '';
    }

    function last(d) {
      if (!d.last.length) return `<p class="ok-line">✅ ${esc(tr('Ошибок не записано'))}</p>`;
      return `<ul class="lrn-list">${d.last.map((e) => {
        const change = changeOf(e);
        return `<li><span class="muted">${esc(when(e.ts))}</span> ${car(e.plate)} ${esc(tr(AREA[e.area] || e.area))}: ${esc(typeName(e))}${change}${e.cured ? ` <span class="lrn-ok">✓ ${esc(tr('теперь читает верно'))}</span>` : ''}${report(e)}</li>`;
      }).join('')}</ul>`;
    }

    const formOf = (s) => esc(s).replace(/\{(car|[A-Z])\}/g, (m, k) => `<i>${esc(tr(SLOT[k] || k))}</i>`);
    function ruleText(r) {
      if (r.kind === 'model') return `${esc(tr('название'))} «<b>${esc(r.said)}</b>» = ${esc(r.real)}`;
      if (r.kind === 'first') return `${esc(tr('первая строка'))} «<b>${formOf(r.pattern)}</b>» = ${esc(tr(KIND[r.field] || r.field))}`;
      return `${esc(tr(r.kind === 'label' ? 'подпись' : 'строка'))} «<b>${formOf(r.pattern)}</b>» = ${esc(tr(FIELD[r.field] || r.field))}`;
    }
    function dict(d) {
      const group = (state, title) => {
        const list = d.rules.filter((r) => r.state === state).sort((a, b) => b.ok - a.ok);
        if (!list.length) return '';
        const key = `d${state}`;
        const short = state === 'learning' && !st.more.has(key) ? list.slice(0, 8) : list;
        return `<h4>${esc(tr(title))} <span class="muted">(${list.length})</span></h4><ul class="lrn-list">${short.map((r) => `<li class="lrn-rule"><span>${ruleText(r)}<small class="muted">${esc(tr('подтвердили {ok}, ошиблось {bad}', { ok: r.ok, bad: r.bad }))}${r.used ? ` · ${esc(tr('сработало {n} раз', { n: r.used }))}` : ''}${r.offBy ? ` · ${esc(tr('выключил(а) {who}', { who: r.offBy }))}` : ''}</small></span>
          ${state === 'off' && !r.offBy ? '' : `<button type="button" class="btn btn--small" data-lrn-rule="${r.id}" data-on="${r.offBy ? 1 : 0}"${st.busy === r.id ? ' disabled' : ''}>${esc(tr(r.offBy ? 'Вернуть' : state === 'learning' ? 'Не включать' : 'Выключить'))}</button>`}</li>`).join('')}</ul>
          ${short.length < list.length ? `<button type="button" class="lrn-link" data-lrn-more="${key}">${esc(tr('показать все'))}</button>` : ''}`;
      };
      const lib = d.library ? `<p class="jr-small">📚 ${esc(tr('Проверенных отчётов в библиотеке: {total}. Код без ИИ сейчас верно читает {good}.', { total: d.library.total, good: d.library.good }))}</p>` : '';
      const body = group('on', 'Работают') + group('learning', 'Ждут подтверждения') + group('off', 'Выключены');
      return `<p class="muted jr-small">${esc(tr('Портал сам замечает, чего не прочёл в отчёте, и запоминает такую строку. После трёх отчётов без ошибок правило включается, а если начинает ошибаться — выключается само.'))}</p>${lib}
        ${st.msg ? `<p class="md-status is-error" role="status">${esc(st.msg)}</p>` : ''}${body || `<p class="muted">${esc(tr('Правил пока нет.'))}</p>`}`;
    }

    function oddLine(o) {
      const v = o.vars || {};
      const m = (n) => `${num(n)} ฿`;
      if (o.type === 'two_rents') return `${deal(v.aId, v.a)} ${esc(ddmm(v.aFrom))}–${esc(ddmm(v.aTo))} · ${deal(v.bId, v.b)} ${esc(ddmm(v.bFrom))}–${esc(ddmm(v.bTo))}`;
      if (o.type === 'same_client') return `${deal(v.aId, v.a)} (#${esc(v.other)}) · ${deal(v.bId, v.b)}`;
      if (o.type === 'dates') return `${esc(full(v.from))} → ${esc(full(v.to))}`;
      if (o.type === 'days') return `${esc(full(v.from))} → ${esc(full(v.to))} · ${esc(tr('в отчёте {d} дн., по датам {n}', { d: v.days, n: v.n }))}`;
      if (o.type === 'one_day') return `${esc(ddmm(v.from))} · ${esc(m(v.sum))}`;
      if (o.type === 'money_cur') return `${esc(num(v.amount))} ${esc(v.currency)} ≈ ${esc(m(v.thb))}`;
      if (o.type === 'swap_quiet') return `${esc(tr('в аренде у него'))} ${car(v.other)}`;
      if (o.type === 'rent_over') return `${esc(ddmm(v.from))}–${esc(ddmm(v.to))} · ${esc(tr('записано {a}, по отчёту {b}', { a: m(v.sum), b: m(v.cost) }))}`;
      if (o.type === 'price_day') return `${esc(m(v.sum))} · ${esc(tr('{a} в день, обычно {b}', { a: m(v.per), b: m(v.usual) }))}`;
      if (o.type === 'total') return esc(tr('аренда {rent}, итог {total}', { rent: m(v.rent), total: m(v.total) }));
      if (o.type === 'deposit') return `${v.id ? `${deal(v.id, v.num)} · ` : ''}${esc(tr('взяли {a}, вернули {b}', { a: `${num(v.taken)} ${v.currency === 'THB' ? '฿' : v.currency}`, b: `${num(v.given)} ${v.currency === 'THB' ? '฿' : v.currency}` }))}`;
      if (o.type === 'km') return esc(tr('в отчёте {a} км, рядом по датам {b} км', { a: num(v.km), b: num(v.near) }));
      if (o.type === 'unknown') return esc(tr(KIND[v.kind] || v.kind));
      if (o.type === 'double') return `${esc(ddmm(v.from))}–${esc(ddmm(v.to))} · ${esc(m(v.sum))}`;
      return (v.off || []).map((x) => `${esc(tr(MONEY[x.k] || x.k))}: ${esc(tr('группа'))} ${esc(m(x.group))}, ${esc(tr('бухгалтер'))} ${esc(m(x.acc))}`).join(' · ');
    }
    function odd(d) {
      const by = new Map();
      for (const o of d.odd) by.set(o.type, [...(by.get(o.type) || []), o]);
      const rows = [...by].sort((a, b) => b[1].length - a[1].length).map(([type, list]) => {
        const open = st.more.has(`o${type}`);
        return `<li class="unc-row"><button type="button" class="unc-row__top" data-lrn-more="o${type}" aria-expanded="${open}"><span>${esc(tr(ODD[type] || type))}</span><b>${list.length}</b><span class="muted" aria-hidden="true">${open ? '▴' : '▾'}</span></button>
          ${open ? `<ul class="lrn-list lrn-list--in">${list.map((o) => `<li><span class="muted">${esc(ddmm(o.ts))}</span> ${(o.vars?.plates || [o.plate]).map(car).join(' ')} ${oddLine(o)}${report(o)}</li>`).join('')}</ul>` : ''}</li>`;
      }).join('');
      return `<p class="muted jr-small">${esc(tr('Каждую ночь портал ищет в данных то, чего не бывает. Сотрудникам об этом он не пишет. Когда данные исправят, строка уйдёт сама.'))}${d.oddClosed ? ` ${esc(tr('За 30 дней ушло: {n}.', { n: d.oddClosed }))}` : ''}</p>
        ${rows ? `<ul class="unc-rows">${rows}</ul>` : d.night ? `<p class="ok-line">✅ ${esc(tr('Странностей нет'))}</p>` : `<p class="muted">${esc(tr('Первая проверка ещё не прошла.'))}</p>`}`;
    }

    function deploy(d) {
      const c = d.deploy;
      const lead = `<p class="muted jr-small">${esc(tr('Перед каждой выкаткой сервер проверяет новую версию на копии базы. Если она считает или читает хуже, выкатка останавливается, а портал работает дальше на прежней.'))}</p>`;
      if (!c) return `${lead}<p class="muted">${esc(tr('Проверок пока не было: первая пройдёт при следующей выкатке.'))}</p>`;
      const title = { 0: '✅ Проверка пройдена', 10: '⛔ Версия не прошла проверку', 11: '⚠ Пройдена с замечаниями' }[c.code] || '❔ Проверить не удалось';
      return `${lead}<p><b>${esc(tr(title))}</b> <span class="muted">${esc(when(c.at))}</span></p><ul class="lrn-list">${(c.lines || []).map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`;
    }

    /* ---------------------------------------------------- Графики и лента */

    const bkkDay = (at) => new Date(Date.parse(at) + 7 * 3600000).toISOString().slice(0, 10);
    const fmtLong = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', day: 'numeric', month: 'long' });
    const long = (day) => fmtLong.format(new Date(`${day}T00:00:00Z`));
    const thb = (n) => `${num(Math.round(n))} ฿`;
    const rate = (r) => (r.total ? (100 * r.bad) / r.total : 0);
    // Поле графика в единицах viewBox
    const W = 300; const H = 150; const L = 8; const R = 12; const T = 26; const B = 24;
    const BASE = H - B;
    const yOf = (v, max) => T + (1 - v / (max || 1)) * (BASE - T);
    const txt = (x, y, s, anchor = 'start', cls = '') => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}"${cls ? ` class="${cls}"` : ''}>${esc(s)}</text>`;
    const badge = (x, y, n) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="8" class="lh-mark"/>${txt(x, y + 3.5, String(n), 'middle', 'lh-mark__n')}`;
    const svg = (label, body) => `<svg class="lh-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}"><line x1="${L}" x2="${W - R}" y1="${BASE}" y2="${BASE}" class="lh-zero"/>${body}</svg>`;
    const few = () => `<p class="muted jr-small">${esc(tr('Данных пока мало.'))}</p>`;

    /** Какие версии показать столбиками: первую, те, после которых отчёты читаются иначе, и сегодняшнюю */
    function versionBars(runs) {
      const steps = runs.filter((r, i) => i && r.was != null && r.was !== r.now);
      const last = runs[runs.length - 1];
      const body = [runs[0], ...steps.filter((r) => r !== last).slice(-BARS)].filter((r) => r !== last);
      return [...body, last];
    }

    /** Номера: у точки графика и у строк ленты один и тот же, по порядку времени. Слипшиеся точки остаются без номера */
    function numbering(h, bars) {
      const days = h.uncertainty;
      const step = days.length > 1 ? (W - L - R) / (days.length - 1) : 0;
      const marks = new Map();
      let n = 0;
      let lastX = -99;
      for (const c of [...h.changes].reverse()) {
        if (!c.point) continue;
        const id = c.point.day || c.point.version;
        if (marks.has(id)) continue;
        if (c.point.chart === 'uncertainty') {
          const i = days.findIndex((d) => d.day === id);
          if (i < 0 || i * step - lastX < 17) continue;
          lastX = i * step;
        } else if (!bars.some((r) => r.version === id)) continue;
        n += 1;
        marks.set(id, n);
      }
      return marks;
    }

    function chartUncertainty(days, marks) {
      if (days.length < 2) return few();
      const max = Math.max(1, ...days.map((d) => d.thb));
      const x = (i) => L + (i * (W - L - R)) / (days.length - 1);
      const y = (v) => yOf(v, max);
      const last = days.length - 1;
      const line = days.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(d.thb).toFixed(1)}`).join(' ');
      const dots = days.map((d, i) => (marks.has(d.day) ? `<line x1="${x(i).toFixed(1)}" x2="${x(i).toFixed(1)}" y1="${(y(d.thb) + 8).toFixed(1)}" y2="${BASE}" class="lh-drop"/>${badge(x(i), y(d.thb), marks.get(d.day))}` : '')).join('');
      const w = (W - L - R) / days.length;
      const hits = days.map((d, i) => `<rect x="${(x(i) - w / 2).toFixed(1)}" y="0" width="${w.toFixed(1)}" height="${BASE}" class="lh-hit"><title>${esc(`${ddmm(d.day)} · ${thb(d.thb)}`)}</title></rect>`).join('');
      // Подпись последней точки — над ней; если там номер, то выше номера
      const lift = marks.has(days[last].day) || marks.has(days[last - 1]?.day) ? 26 : 12;
      return svg(tr('Неуверенность по дням'), `<path d="${line} L${x(last).toFixed(1)},${BASE} L${L},${BASE} Z" class="lh-area"/><path d="${line}" class="lh-line"/>
        ${dots}${marks.has(days[last].day) ? '' : `<circle cx="${x(last).toFixed(1)}" cy="${y(days[last].thb).toFixed(1)}" r="4" class="lh-dot"/>`}
        ${txt(L, 13, thb(days[0].thb))}${txt(W - 2, Math.max(13, y(days[last].thb) - lift), thb(days[last].thb), 'end', 'lh-strong')}
        ${txt(L, H - 8, ddmm(days[0].day))}${txt(W - R, H - 8, ddmm(days[last].day), 'end')}${hits}`);
    }

    /** Столбики: { v, title, mark } — последний выделен */
    function chartBars(label, items, from, to) {
      if (!items.length) return few();
      const max = Math.max(1, ...items.map((d) => d.v));
      const w = (W - L - R) / items.length;
      const gap = items.length > 8 ? 1 : 7;
      return svg(label, `${items.map((d, i) => {
        const x = L + i * w + gap;
        const bw = w - gap * 2;
        const y = Math.min(BASE - 2, yOf(d.v, max));
        const r = Math.min(4, BASE - y);
        const end = i === items.length - 1;
        return `<path d="M${x.toFixed(1)},${BASE} V${(y + r).toFixed(1)} q0,-${r} ${r},-${r} h${(bw - 2 * r).toFixed(1)} q${r},0 ${r},${r} V${BASE} Z" class="lh-bar${end ? ' is-now' : ''}"><title>${esc(d.title)}</title></path>
          ${txt(x + bw / 2, y - 5, num(d.v), 'middle', end || !i ? 'lh-strong' : 'lh-val')}${d.mark ? badge(x + bw / 2, BASE - 12, d.mark) : ''}`;
      }).join('')}${txt(L, H - 8, from)}${txt(W - R, H - 8, to, 'end')}`);
    }

    const tile = (title, big, side, tone, chart, note) => `<section class="card lh-tile"><h3>${esc(tr(title))}</h3>
      <p class="lh-big"><b>${esc(big)}</b>${side ? ` <span class="lh-${tone}">${esc(side)}</span>` : ''}</p>${chart}<p class="lh-note">${esc(tr(note))}</p></section>`;
    /** «↓ 79 % с 14 декабря» */
    function since(was, now, day) {
      if (!was || was === now) return ['', 'mid'];
      const p = Math.round((100 * Math.abs(now - was)) / was);
      if (!p) return ['', 'mid'];
      return now < was ? [tr('↓ {n} % с {d}', { n: p, d: long(day) }), 'ok'] : [tr('↑ {n} % с {d}', { n: p, d: long(day) }), 'bad'];
    }

    function charts(d, h, bars, marks) {
      const days = h.uncertainty;
      const u = days[days.length - 1];
      const [uSide, uTone] = u ? since(days[0].thb, u.thb, days[0].day) : ['', 'mid'];
      const last = bars[bars.length - 1];
      const [lSide, lTone] = last ? since(rate(bars[0]), rate(last), bkkDay(bars[0].at)) : ['', 'mid'];
      const weeks = [...d.weeks].reverse().filter((w) => w.per100 != null);
      const w = weeks[weeks.length - 1];
      const prev = weeks[weeks.length - 2];
      const best = weeks.length > 2 && weeks.slice(0, -1).every((x) => x.per100 > w.per100);
      return `<div class="lh-tiles">
        ${tile('Неуверенность данных', u ? thb(u.thb) : '—', uSide, uTone, chartUncertainty(days, marks), 'Сколько денег Аналитик не может подтвердить')}
        ${tile('Код не прочёл бы сам', last ? tr('{n} из {m}', { n: num(last.bad), m: num(last.total) }) : '—', lSide, lTone, last ? chartBars(tr('Ошибок на 100 проверенных отчётов'), bars.map((r) => ({
    v: rate(r), mark: r === last && !(r.was != null && r.was !== r.now) ? 0 : marks.get(r.version),
    title: `${ddmm(bkkDay(r.at))} · ${r.version} · ${tr('{n} из {m}', { n: num(r.bad), m: num(r.total) })}`
  })), ddmm(bkkDay(bars[0].at)), tr('сегодня')) : few(), 'Ошибок на 100 проверенных отчётов у разных версий кода')}
        ${tile('Ошибки в новых отчётах', w ? tr('{n} на 100', { n: num(w.per100) }) : '—', prev ? tr('на прошлой неделе {n}', { n: num(prev.per100) }) : '', 'mid', chartBars(tr('Ошибок на 100 отчётов по неделям'), weeks.map((x) => ({
    v: x.per100, title: `${ddmm(x.week)}–${ddmm(plus6(x.week))} · ${tr('{n} из {m}', { n: num(x.wrong), m: num(x.reports) })}`
  })), weeks.length ? ddmm(weeks[0].week) : '', tr('эта неделя')), best ? 'Лучшая неделя за всё время' : 'Пока без явного спада')}
      </div>`;
    }

    /** Строка ленты: что стало с ошибками и на чём проверено */
    function outcome(c) {
      const notes = [];
      let main = '';
      if (c.metric === 'library' && c.was != null) {
        main = `${num(c.was)} → ${num(c.now)}`;
        notes.push(c.verdict === 'look' && c.note ? '' : tr('отчётов с ошибкой, проверено на {n}', { n: num(c.compared) }));
        if (c.shared) notes.push(tr('вместе с другими изменениями этой выкатки'));
      }
      if (c.metric === 'uncertainty' && c.was != null) { main = `${num(c.was)} → ${thb(c.now)}`; notes.push(tr('совпало по времени: влияют и ответы людей')); }
      if (c.metric === 'bot') {
        main = c.was == null ? '' : `${num(c.was)} → ${num(c.now)}`;
        notes.push(c.was == null ? tr('нужно хотя бы 15 диалогов после выкатки, сейчас {n}', { n: num(c.compared) }) : tr('диалогов с ошибкой на 100, после выкатки — {n}', { n: num(c.compared) }));
      }
      if (c.metric === 'actions') main = c.done + c.undone ? tr('решений: {n}, отменено: {m}', { n: num(c.done + c.undone), m: num(c.undone) }) : tr('решений ещё не было');
      if (c.metric === 'inbox') { main = tr('доделано сообщений: {n}', { n: num(c.done) }); notes.push(tr('после перезапусков сервера')); }
      if (c.metric === 'dictionary') {
        main = c.on ? tr('срабатываний: {n}', { n: num(c.used) }) : '';
        notes.push(c.on ? tr('включился после 3 верных отчётов') : c.by ? tr('выключил(а) {who}', { who: c.by }) : tr('выключился сам: начал ошибаться'));
      }
      if (c.note) notes.push(tr(c.note));
      return `<b>${esc(main)}</b><small>${esc(notes.filter(Boolean).join(' · '))}</small>`;
    }
    const titleOf = (c) => (c.metric === 'dictionary' ? tr(c.model ? 'Словарь: названия моделей ({n})' : 'Словарь: подписи и строки ({n})', { n: c.n }) : c.kind === 'version' ? tr('Новая версия {v}', { v: c.version }) : tr(c.title));

    function feed(d) {
      const h = d.history;
      const bars = h.runs.length ? versionBars(h.runs) : [];
      const marks = numbering(h, bars);
      const all = st.more.has('feed');
      const list = all ? h.changes : h.changes.slice(0, FEED_SHORT);
      return `${charts(d, h, bars, marks)}
        <section class="card lh-feed"><h3>${esc(tr('Что поменяли и что это дало'))}</h3><ul>${list.map((c) => {
    const [tone, word] = VERDICT[c.verdict] || VERDICT.soon;
    // Стрелка — только там, где ошибок стало меньше или больше; у решений и сообщений её нет
    const said = c.verdict === 'helped' && c.metric !== 'library' ? '✓ помогает' : word;
    const n = c.point ? marks.get(c.point.day || c.point.version) : 0;
    return `<li><span class="lh-n">${n ? `<i>${n}</i>` : ''}</span><span class="lh-d">${esc(ddmm(bkkDay(c.at)))}</span><span class="lh-w"><b>${esc(titleOf(c))}</b><small>${esc(tr(WHO[c.kind] || c.kind))}</small></span><span class="lh-r">${outcome(c)}</span><span class="lh-v lh-${tone}">${esc(tr(said))}</span></li>`;
  }).join('')}</ul>${all || list.length === h.changes.length ? '' : `<button type="button" class="lrn-link" data-lrn-more="feed">${esc(tr('показать все'))} (${h.changes.length})</button>`}</section>`;
    }

    /* ---------------------------------------------------- Клиентский бот */

    /** Диалоги с ошибкой по неделям, цель, что код видит сам и последние ошибки с переходом в переписку */
    function bot(d) {
      const b = d.bot;
      const weeks = [...(b?.weeks || [])].reverse().filter((w) => w.per100 != null);
      if (!weeks.length) return `<section class="card"><h3>${esc(tr('Клиентский бот'))}</h3>${few()}</section>`;
      const w = weeks[weeks.length - 1];
      const prev = weeks[weeks.length - 2];
      const [side, tone] = !prev || prev.per100 === w.per100 ? ['', 'mid'] : [tr('на прошлой неделе {n}', { n: num(prev.per100) }), w.per100 < prev.per100 ? 'ok' : 'bad'];
      const goal = b.ready ? tr('Цель достигнута: меньше {n} две недели подряд. Можно начинать автоматическое оформление.', { n: b.goal })
        : tr('Цель — меньше {n} две полные недели подряд, тогда начинаем автоматическое оформление. Таких недель сейчас: {k} из {m}.', { n: b.goal, k: b.good, m: b.goalWeeks });
      const rows = b.weeks.map((x) => [`${esc(ddmm(x.week))}–${esc(ddmm(plus6(x.week)))}${x.week === b.current ? ` <span class="muted">${esc(tr('ещё идёт'))}</span>` : ''}`,
        num(x.dialogs), num(x.wrong), `<b>${x.per100 == null ? '—' : num(x.per100)}</b>`, num(x.faults.repeat), num(x.faults.hello), num(x.faults.language), num(x.called)]);
      const last = b.last.length ? `<ul class="lrn-list">${b.last.map((e) => `<li><span class="muted">${esc(when(e.at))}</span> ${esc(e.text)} <button type="button" class="lrn-link" data-lrn-chat="${esc(e.key)}">💬 ${esc(tr('переписка'))}</button></li>`).join('')}</ul>`
        : `<p class="ok-line">✅ ${esc(tr('Ошибок не записано'))}</p>`;
      return `<section class="card lh-bot"><h3>${esc(tr('Диалоги с ошибкой бота'))}</h3>
        <p class="lh-big"><b>${esc(tr('{n} из 100', { n: num(w.per100) }))}</b>${side ? ` <span class="lh-${tone}">${esc(side)}</span>` : ''}</p>
        ${chartBars(tr('Диалогов с ошибкой на 100 по неделям'), weeks.map((x) => ({ v: x.per100, title: `${ddmm(x.week)}–${ddmm(plus6(x.week))} · ${tr('{n} из {m}', { n: num(x.wrong), m: num(x.dialogs) })}` })), ddmm(weeks[0].week), w.week === b.current ? tr('эта неделя') : ddmm(w.week))}
        <p class="lh-note">${esc(goal)}</p></section>
        <section class="card lrn-body"><h3>${esc(tr('По неделям'))}</h3>
        <p class="muted jr-small">${esc(tr('Ошибки отмечает ИИ-Продажник, когда разбирает диалоги. Повтор, приветствие посреди разговора и чужой язык код видит сам.'))}</p>
        ${table(['Неделя', 'Диалогов', 'С ошибкой', 'На 100 диалогов', 'Повторился', 'Поздоровался снова', 'Чужой язык', 'Позвал менеджера'], rows)}
        <h3>${esc(tr('Последние ошибки'))}</h3>${last}</section>`;
    }

    /* ---------------------------------------------------- По темам */

    function topics(d) {
      const t = d.history.topics;
      if (!t) return `<section class="card">${few()}</section>`;
      const per = (n, total) => (total ? (100 * n) / total : 0);
      const rows = t.list.filter((x) => x.was || x.now).map((x) => ({ ...x, a: per(x.was, t.first.total), b: per(x.now, t.last.total) }));
      const max = Math.max(0.1, ...rows.flatMap((x) => [x.a, x.b]));
      const at = (v) => ((100 * v) / max).toFixed(1);
      const word = (x) => (!x.now ? ['ok', '✓ научился'] : x.b <= x.a * 0.6 ? ['ok', '↓ меньше'] : x.b > x.a * 1.15 ? ['bad', '↑ больше'] : ['mid', 'почти так же']);
      return `<section class="card lh-topics"><h3>${esc(tr('Чему код уже научился, а чему нет'))}</h3>
        <p class="lh-note">${esc(tr('Ошибок на 100 проверенных отчётов: у версии {d} и у сегодняшней. Сейчас в проверке {n}.', { d: long(bkkDay(t.first.at)), n: num(t.last.total) }))}</p>
        <p class="lh-key"><span><i class="is-was"></i>${esc(long(bkkDay(t.first.at)))}</span><span><i></i>${esc(tr('сегодня'))}</span></p>
        <ul>${rows.map((x) => {
    const [tone, w] = word(x);
    const hint = x.typo ? tr('{n} из {m} — опечатки авторов: верного номера в тексте нет', { n: x.typo, m: x.now }) : x.hints.map((s) => tr(s)).join(', ');
    return `<li><span class="lh-w"><b>${esc(tr(TOPIC[x.key]))}</b>${hint ? `<small>${esc(hint)}</small>` : ''}</span>
          <span class="lh-track" title="${esc(tr('{a} → {b} отчётов с ошибкой', { a: x.was, b: x.now }))}"><span class="lh-track__in"><s style="left:${at(Math.min(x.a, x.b))}%;width:${at(Math.abs(x.a - x.b))}%"></s><i class="is-was" style="left:${at(x.a)}%"></i><i style="left:${at(x.b)}%"></i></span></span>
          <span class="lh-ab">${num(x.a)} → <b>${num(x.b)}</b></span><span class="lh-v lh-${tone}">${esc(tr(w))}</span></li>`;
  }).join('')}</ul></section>`;
    }

    /* ---------------------------------------------------- Сборка */

    /** О чём писали в группе, а такого вида отчёта ещё нет: по этому списку в код добавляют правила */
    function unknown(d) {
      const lead = `<p class="muted jr-small">${esc(tr('В группе написали о том, чего портал ещё не умеет записывать. Он ничего не выдумывает и ждёт нового правила в коде. Делать вам ничего не нужно.'))}</p>`;
      const list = d.events || [];
      if (!list.length) return `${lead}<p class="ok-line">✅ ${esc(tr('Таких сообщений нет'))}</p>`;
      return `${lead}<ul class="lrn-list">${list.map((e) => `<li><span class="muted">${esc(when(e.ts))}</span> ${esc(e.event)}${report({ ...e, id: `e${e.messageId}` })}</li>`).join('')}</ul>`;
    }

    const DONE = { fixed: 'исправил Аналитик', wrong: 'исправил человек', parsed: 'разобрал Аналитик', asked: 'ждёт ответа', author: 'спросили автора' };
    /** Отчёты недели, которые портал прочитал неверно или не понял: Кадровик больше не ставит по ним задачу людям */
    function misread(d) {
      const w = d.week;
      if (!w) return '';
      const a = w.accuracy;
      const lead = `<p class="muted jr-small">${esc(a.pct == null ? tr('За неделю проверенных отчётов ещё нет.')
        : tr('Верно {pct} %: {ok} из {of}. По этому списку правим код, делать вам ничего не нужно.', { pct: a.pct, ok: num(a.ok), of: num(a.ok + a.wrong + a.missed) }))}</p>`;
      if (!w.list.length) return `${lead}<p class="ok-line">✅ ${esc(tr('Таких сообщений нет'))}</p>`;
      return `${lead}<ul class="lrn-list">${w.list.map((e) => `<li><span class="muted">${esc(when(e.ts))}</span> ${esc(tr(e.what === 'wrong' ? 'прочитали неверно' : 'не поняли'))} · ${esc(tr(DONE[e.verdict] || e.verdict))}${report({ ...e, id: `w${e.messageId}` })}</li>`).join('')}</ul>`;
    }

    const log = (d) => [['За неделю прочитали неверно', misread], ['Система этого ещё не умеет', unknown], ['По неделям', weeks], ['Виды ошибок', types], ['Последние', last]].map(([title, fn]) => `<h3>${esc(tr(title))}</h3>${fn(d)}`).join('');
    /** Как читали отчёты последние версии: видно, что выкатка ничего не испортила */
    function versions(runs) {
      const list = runs.slice(-10).reverse();
      if (!list.length) return '';
      return `<h4>${esc(tr('Как версии читают отчёты'))}</h4><ul class="lrn-list">${list.map((r) => `<li><span class="muted">${esc(when(r.at))}</span> <b>${esc(r.version)}</b> · ${r.was == null || r.was === r.now
        ? esc(tr('ошибок {n} из {m}', { n: num(r.bad), m: num(r.total) }))
        : `<span class="lh-${r.now < r.was ? 'ok' : 'bad'}">${esc(tr('ошибок {a} → {b}, проверено на {n}', { a: num(r.was), b: num(r.now), n: num(r.compared) }))}</span>`}</li>`).join('')}</ul>`;
    }
    const inCard = (fn) => (d) => `<section class="card lrn-body">${fn(d)}</section>`;
    const VIEW = { feed, bot, topics, dict: inCard(dict), odd: inCard(odd), log: inCard(log), deploy: inCard((d) => deploy(d) + versions(d.history.runs)) };

    /** Вкладка «Настройки → 🧠 Обучение» */
    function render() {
      ensure();
      const d = st.data;
      if (!d) return `<div class="lrn"><section class="card"><p class="muted">${esc(tr(st.failed ? 'Не получилось загрузить. Обновите страницу.' : 'Считаем ошибки…'))}</p></section></div>`;
      const count = { dict: d.rules.filter((r) => r.state === 'on').length, odd: d.odd.length };
      return `<div class="lrn"><div class="chips lrn-parts" role="group" aria-label="${esc(tr('🧠 Обучение'))}">${PARTS.map(([k, l]) => `<button type="button" class="chip" data-lrn-part="${k}" aria-pressed="${st.part === k}">${esc(tr(l))}${count[k] ? ` · ${count[k]}` : ''}</button>`).join('')}</div>
        ${VIEW[st.part](d)}</div>`;
    }

    /** В «Аналитике» — только вход сюда */
    const link = () => `<p class="lrn lrn-go"><button type="button" class="lrn-link" data-lrn-go>🧠 ${esc(tr('Чему система научилась и где ошибается'))}</button></p>`;
    const show = (part) => { if (VIEW[part]) st.part = part; };

    async function toggleRule(id, on) {
      st.busy = id;
      st.msg = '';
      ctx.rerender();
      try { st.data.rules = (await api('/learning/rule', { method: 'POST', body: { id, on } })).rules; } catch { st.msg = tr('Не получилось сохранить. Попробуйте ещё раз.'); }
      st.busy = null;
      ctx.rerender();
    }

    function onClick(event) {
      const el = event.target;
      if (!el.closest('.lrn')) return false;
      if (el.closest('[data-lrn-go]')) { ctx.openTab(); return true; }
      const part = el.closest('[data-lrn-part]');
      if (part) { st.part = part.dataset.lrnPart; ctx.rerender(); return true; }
      const more = el.closest('[data-lrn-more]');
      if (more) {
        const k = more.dataset.lrnMore;
        if (st.more.has(k)) st.more.delete(k); else st.more.add(k);
        ctx.rerender();
        return true;
      }
      const rule = el.closest('[data-lrn-rule]');
      if (rule) { toggleRule(Number(rule.dataset.lrnRule), rule.dataset.on === '1'); return true; }
      const dl = el.closest('[data-lrn-deal]');
      if (dl) { ctx.openDeal(Number(dl.dataset.lrnDeal)); return true; }
      const chat = el.closest('[data-lrn-chat]');
      if (chat) { ctx.openChat(chat.dataset.lrnChat); return true; }
      const c = el.closest('[data-lrn-car]');
      if (c) { ctx.openCar(c.dataset.lrnCar); return true; }
      return false;
    }

    return { render, link, show, onClick };
  }

  window.STAFF_LEARN = { create };
})();
