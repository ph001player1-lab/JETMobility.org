/*
 * 📉 Ошибки и обучение (решение владельца 25.12; сервер — server/src/learning.js).
 * Блок во вкладке «🔎 Аналитик», видят владелец и админ. Свёрнут: в заголовке — ошибок на 100 отчётов за эту неделю и
 * прошлую. Внутри шесть частей:
 *  - по неделям: сколько отчётов прочли, сколько неверно, на 100 отчётов;
 *  - виды ошибок: сколько было, сколько код уже читает верно, повторялись ли;
 *  - последние: было → стало, с текстом отчёта;
 *  - словарь: чему научились сами; правило можно выключить и вернуть;
 *  - ночная проверка: что в данных не похоже на правду;
 *  - выкатка: что показала самопроверка новой версии.
 * Тексты — trRu (словари tr.<язык>.js), названия правил Аналитика — an.r.* (i18n).
 */
(function () {
  'use strict';

  const AREA = {
    report: 'Отчёт прочли неверно', author: 'Опечатка в отчёте', analyst: 'Решение Аналитика отменили', guess: 'Догадка Аналитика не подтвердилась',
    status: 'Статус машины был неверным', release: 'Исправили выкаткой'
  };
  const TYPE = {
    kind: 'вид отчёта', plate: 'номер машины', dates: 'даты', rent: 'сумма аренды', deposit: 'залог', delivery: 'доставка', km: 'пробег', fuel: 'топливо',
    parts: 'машины по дням', ws: 'поправил человек при сверке', fix_dates: 'поправили даты', fix_client: 'поправили клиента', one_off: 'разовая правка данных',
    library: 'новая версия стала хуже читать отчёт'
  };
  const FIELD = { dFrom: 'дата начала', dTo: 'дата возврата', km: 'пробег', fuel: 'топливо', deposit: 'залог', rent: 'сумма аренды', delivery: 'доставка' };
  const KIND = {
    booking: 'бронь', issue: 'выдача', return: 'возврат', extension: 'продление', changed: 'замена', change_task: 'задача на замену', pickup_task: 'задача забрать',
    payment: 'оплата', note: 'заметка', service: 'сервис'
  };
  const STATUS = { free: 'свободна', rent: 'в аренде', reserve: 'бронь', service: 'в сервисе' };
  const SLOT = { M: 'сумма', D: 'дата', N: 'число', P: 'процент', T: 'время', car: 'номер машины' };
  const ODD = {
    two_rents: 'Одна машина в двух арендах сразу', same_client: 'Похоже, одна аренда записана на две машины', dates: 'Дата возврата раньше начала',
    days: 'Дней в отчёте не столько, сколько по датам', one_day: 'Один день, а сумма как за несколько', total: 'Итог не сходится с суммами отчёта',
    deposit: 'Вернули больше залога, чем взяли', km: 'Пробег сильно отличается', unknown: 'Номера нет в «Парке»', double: 'Одна и та же аренда записана дважды',
    money_day: 'Деньги за день: группа и бухгалтер расходятся', money_twice: 'Деньги за день: в группе вдвое больше, чем у бухгалтера'
  };
  const MONEY = { revenue: 'доход', prepaid: 'предоплата', deposit: 'залог взяли', returned: 'залог вернули' };
  const PARTS = [['weeks', 'По неделям'], ['types', 'Виды ошибок'], ['last', 'Последние'], ['dict', 'Словарь'], ['odd', 'Ночная проверка'], ['deploy', 'Выкатка']];
  const STALE_MS = 5 * 60 * 1000;

  function create(ctx) {
    const { api, esc } = ctx;
    const tr = (s, p) => window.trRu(s, p);
    const st = { data: null, loading: false, failed: false, at: 0, open: false, part: 'weeks', more: new Set(), busy: null, msg: '' };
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
    `${esc(ddmm(w.week))}–${esc(ddmm(plus6(w.week)))}${i ? '' : ` <span class="muted">${esc(tr('идёт'))}</span>`}`, num(w.reports), num(w.wrong), `<b>${w.per100 == null ? '—' : num(w.per100)}</b>`, num(w.author), num(w.analyst + w.guess), num(w.status)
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
      if (e.area === 'release') return e.now ? ` <small class="muted">${esc(e.now)}</small>` : '';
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

    const VIEW = { weeks, types, last, dict, odd, deploy };

    function render() {
      ensure();
      const d = st.data;
      if (!d) return st.failed ? '' : `<section class="card lrn"><p class="muted">📉 ${esc(tr('Считаем ошибки…'))}</p></section>`;
      const [now, prev] = d.weeks;
      const on = d.rules.filter((r) => r.state === 'on').length;
      const head = [
        now && now.per100 != null ? tr('на этой неделе {n} на 100 отчётов', { n: num(now.per100) }) : '',
        prev && prev.per100 != null ? tr('на прошлой {n}', { n: num(prev.per100) }) : '',
        on ? tr('правил в словаре: {n}', { n: on }) : '',
        d.odd.length ? tr('ночная проверка: {n}', { n: d.odd.length }) : ''
      ].filter(Boolean).join(' · ');
      const count = { dict: on, odd: d.odd.length };
      const body = st.open ? `<div class="chips lrn-parts" role="group" aria-label="${esc(tr('Ошибки и обучение'))}">${PARTS.map(([k, l]) => `<button type="button" class="chip" data-lrn-part="${k}" aria-pressed="${st.part === k}">${esc(tr(l))}${count[k] ? ` <b>${count[k]}</b>` : ''}</button>`).join('')}</div>
        <div class="lrn-body">${VIEW[st.part](d)}</div>` : '';
      return `<section class="card lrn">
        <button type="button" class="lrn__head" data-lrn-toggle aria-expanded="${st.open}"><span><b>📉 ${esc(tr('Ошибки и обучение'))}</b><small class="muted">${esc(head)}</small></span><span class="muted" aria-hidden="true">${st.open ? '▴' : '▾'}</span></button>
        ${body}
      </section>`;
    }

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
      if (el.closest('[data-lrn-toggle]')) { st.open = !st.open; ctx.rerender(); return true; }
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
      const c = el.closest('[data-lrn-car]');
      if (c) { ctx.openCar(c.dataset.lrnCar); return true; }
      return false;
    }

    return { render, onClick };
  }

  window.STAFF_LEARN = { create };
})();
