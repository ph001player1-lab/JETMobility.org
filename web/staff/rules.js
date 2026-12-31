/*
 * Вкладка «📚 Правила компании» — все правила в одном месте (решение владельца 11.12).
 * Читают все сотрудники и агенты (кроме инвесторов); меняют владелец и админ.
 *
 * Разделы:
 *   🔑 Аренда   — расчётный час + пункты;
 *   🚚 Доставка — цены за поездку + пункты;
 *   💰 Деньги   — предоплата брони (по сезонам «Прайса»: без предоплаты до N дней, ступени ①②③),
 *                 скидки («Вне прайса», причины) + пункты;
 *   🤝 Агентам  — что агент вне офиса решает сам (скидка, предоплата) + пункты;
 *   📌 Другое   — остальные пункты.
 * Пункты — база знаний: по ним отвечают клиентский бот и «Помощник», «🌐 Сайт» — на сайте.
 * Изменения — в журнал; что поменялось с прошлого раза — «🆕» (отметка «прочитал» — в этом браузере).
 * Сервер — companyRules.js, kb.js, prepay.js.
 */
(function () {
  'use strict';

  const SECTIONS = [['rent', '🔑', 'Аренда'], ['delivery', '🚚', 'Доставка'], ['money', '💰', 'Деньги'], ['agents', '🤝', 'Агентам'], ['other', '📌', 'Другое']];
  const SEC_KEY = 'jr_rules_sec';
  const SEEN_KEY = 'jr_rules_seen';
  // До первого «прочитал» новым считается всё, что поменяли после запуска вкладки
  const SEEN_DEFAULT = '2026-12-11T00:00:00.000Z';
  const KB_LANG = { en: 'EN', th: 'TH', zh: '中文' };
  const STEP_KINDS = ['pct', 'thb', 'none'];
  const ERR = {
    owner_or_admin_only: 'Только владелец и админ.', bad_time: 'Время — в формате ЧЧ:ММ.', bad_price: 'Цена — целое число от 0 до 100 000.',
    title_required: 'Напишите заголовок.', body_required: 'Напишите текст.', unknown_item: 'Пункт не найден — обновите страницу.',
    too_many: 'Пунктов уже 200 — удалите лишние.', kb_system: 'Этот пункт нужен системе — его можно изменить, но не удалить.',
    bad_percent: 'Процент — числом от 1 до 100.', bad_amount: 'Сумма — целым числом больше нуля.', bad_days: 'Дни — числом от 0 до 90.',
    no_reasons: 'Нужна хотя бы одна причина.', bad_date: 'Выберите день: сегодня или позже.'
  };

  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* приватный режим */ } }
  };

  function create(ctx) {
    const { api, esc } = ctx;
    const savedSec = store.get(SEC_KEY);
    const st = {
      data: null, failed: false, sec: SECTIONS.some(([id]) => id === savedSec) ? savedSec : 'all',
      kbEdit: null, kbNewSec: 'other', prepayEdit: false, busy: false, msg: null, seenAt: store.get(SEEN_KEY) || SEEN_DEFAULT
    };

    const secName = (id) => trRu((SECTIONS.find((s) => s[0] === id) || SECTIONS[4])[2]);
    const secIcon = (id) => (SECTIONS.find((s) => s[0] === id) || SECTIONS[4])[1];
    const money = (n) => `${new Intl.NumberFormat(window.STAFF_LOCALE || 'ru-RU').format(Number(n) || 0)} ฿`;
    const when = (iso) => (iso ? new Date(iso).toLocaleString(window.STAFF_LOCALE || 'ru-RU', { timeZone: 'Asia/Bangkok', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');
    const isNew = (iso) => Boolean(iso) && iso > st.seenAt;
    const errText = (err) => (ERR[err?.code] ? trRu(ERR[err.code]) : err?.message || trRu('Не получилось — попробуйте ещё раз.'));
    const status = (where) => (st.msg && st.msg.where === where ? `<p class="md-status is-${st.msg.kind}" role="status">${esc(st.msg.text)}</p>` : '');

    async function load() {
      try {
        st.data = await api('/rules');
        st.failed = false;
      } catch {
        st.failed = true;
      }
      ctx.rerender();
    }

    /** Открыть вкладку на разделе (ссылка «📚 Правила» из форм) */
    function setSection(sec) {
      if (SECTIONS.some(([id]) => id === sec)) st.sec = sec;
    }

    /** Пока правят пункт или таблицу — фоновое обновление вкладку не трогает */
    function canRefresh() {
      const view = document.querySelector('.rl');
      return !st.kbEdit && !st.prepayEdit && !view?.querySelector('form[data-dirty]')
        && !(view && view.contains(document.activeElement) && document.activeElement.matches('input, select, textarea'));
    }

    /* ------------------------------------------------------------ Вид */

    function render() {
      if (st.failed) return `<div class="rl"><div class="card empty">${trRu('Не удалось загрузить правила. Обновите страницу.')}</div></div>`;
      const d = st.data;
      if (!d) return `<div class="rl"><div class="card empty">${trRu('Загрузка…')}</div></div>`;
      const chips = [['all', '', trRu('Все')], ...SECTIONS.map(([id, icon]) => [id, icon, secName(id)])]
        .map(([id, icon, name]) => `<button type="button" class="chip" data-rl-sec="${id}" aria-pressed="${st.sec === id}">${icon ? `${icon} ` : ''}${esc(name)}${id !== 'all' && changedIn(id) ? ' <span class="rl-new">🆕</span>' : ''}</button>`).join('');
      const secs = SECTIONS.filter(([id]) => st.sec === 'all' || st.sec === id).map(([id]) => renderSection(id)).join('');
      return `<div class="rl">
        <section class="card set-sec rl-intro"><h2>📚 ${trRu('Правила компании')}</h2>
          <p class="mk-text">${trRu('Все правила компании в одном месте: аренда, доставка, деньги, условия для агентов. По этим пунктам отвечают клиентский бот и «Помощник». Пункты с отметкой «🌐 Сайт» видны клиентам на сайте.')}</p>
          ${d.canEdit ? `<p class="mk-tip">${trRu('Меняют владелец и админ. Каждое изменение попадает в журнал внизу, а сотрудники видят отметку «🆕».')}</p>` : `<p class="mk-tip">${trRu('Меняют владелец и админ. Если правило устарело — напишите им.')}</p>`}
          ${newBanner()}</section>
        <div class="chips rl-secs">${chips}</div>
        ${secs}
        ${renderLog()}
      </div>`;
    }

    /** Изменения с прошлого «прочитал» (свои не считаем) */
    function unseen() {
      const me = ctx.me?.()?.email;
      return (st.data?.log || []).filter((x) => isNew(x.at) && x.email !== me);
    }
    const changedIn = (sec) => unseen().some((x) => x.section === sec) || (st.data?.items || []).some((x) => x.section === sec && isNew(x.updatedAt));

    function newBanner() {
      const list = unseen();
      const items = (st.data.items || []).filter((x) => isNew(x.updatedAt));
      if (!list.length && !items.length) return '';
      const rows = list.length
        ? list.slice(0, 6).map((x) => `<li>${secIcon(x.section)} <b>${esc(x.title)}</b> — ${esc(x.what)} <span class="muted jr-small">${esc(when(x.at))}${x.by ? ` · ${esc(x.by)}` : ''}</span></li>`).join('')
        : items.slice(0, 6).map((x) => `<li>${secIcon(x.section)} <b>${esc(x.title)}</b></li>`).join('');
      return `<div class="rl-banner"><b>🆕 ${trRu('Правила менялись')}</b><ul>${rows}</ul>
        <button type="button" class="btn btn--small" data-rl-seen>👍 ${trRu('Прочитал')}</button></div>`;
    }

    function renderSection(id) {
      const d = st.data;
      const items = d.items.filter((x) => x.section === id);
      const special = id === 'rent' ? `${daysOffCard()}${checkoutCard()}` : id === 'delivery' ? deliveryCard() : id === 'money' ? `${prepayCard()}${discountCard()}` : id === 'agents' ? agentCard() : '';
      const list = items.map((x, i) => (st.kbEdit === x.id ? kbForm(x) : kbCard(x, i, items.length))).join('');
      const add = d.canEdit && st.kbEdit !== 'new'
        ? `<div class="set-actions"><button type="button" class="btn btn--small" data-rl-kb-edit="new" data-sec="${id}">＋ ${trRu('Добавить пункт')}</button></div>` : '';
      const form = st.kbEdit === 'new' && st.kbNewSec === id ? kbForm(null) : '';
      const empty = !special && !items.length && !form ? `<p class="muted">${trRu('Пунктов пока нет.')}</p>` : '';
      return `<section class="rl-sec" id="rl-${id}"><h3 class="rl-sec__h">${secIcon(id)} ${esc(secName(id))}</h3>
        ${special}${list}${form}${empty}${add}${status(`kb-${id}`)}</section>`;
    }

    /* ------------------------------------- Дни, когда офис не работает */

    const bkkToday = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    const dayText = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(window.STAFF_LOCALE || 'ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' });

    function daysOffCard() {
      const list = st.data.daysOff || [];
      const today = bkkToday();
      const chips = list.map((d) => `<span class="chip rl-day">${esc(dayText(d))}${d === today ? ` · ${trRu('сегодня')}` : ''}${st.data.canEdit ? ` <button type="button" data-rl-day-del="${esc(d)}" aria-label="${trRu('Убрать')}"${st.busy ? ' disabled' : ''}>✕</button>` : ''}</span>`).join('');
      let next = today;
      while (list.includes(next)) next = new Date(Date.parse(`${next}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
      const edit = st.data.canEdit ? `<form class="mk-form rl-inline" data-rl-dayoff>
          <label class="field"><span>${trRu('Ещё день')}</span><input class="search" type="date" name="date" value="${next}" min="${today}" required></label>
          <button type="submit" class="btn btn--primary btn--small"${st.busy ? ' disabled' : ''}>${trRu('Добавить')}</button></form>` : '';
      return `<article class="card set-sec"><h4>🎄 ${trRu('Когда офис не работает')}</h4>
        <div class="rl-days">${chips || `<span class="muted">${trRu('Выходных дней не задано: работаем каждый день.')}</span>`}</div>
        <p class="mk-text">${trRu('В эти дни бот подбирает технику и принимает заявки как обычно, но говорит клиенту, что офис закрыт, и не обещает выдачу на этот день.')}</p>
        ${edit}${status('dayoff')}</article>`;
    }

    /* ---------------------------------------------- Расчётный час */

    function checkoutCard() {
      const time = st.data.checkout?.time || '16:00';
      const edit = st.data.canEdit ? `<form class="mk-form rl-inline" data-rl-checkout>
          <label class="field"><span>${trRu('Расчётный час')}</span><input class="search" type="time" name="time" value="${esc(time)}" step="900" required></label>
          <button type="submit" class="btn btn--primary btn--small"${st.busy ? ' disabled' : ''}>${trRu('Сохранить')}</button></form>` : '';
      return `<article class="card set-sec"><h4>🕓 ${trRu('Расчётный час')}: <b>${esc(time)}</b></h4>
        <p class="mk-text">${trRu('До этого часа клиент возвращает технику в последний день аренды. Если в договоре указано другое время — берётся время из договора. Через 30 минут после срока без возврата — «просрочено».')}</p>
        ${edit}${status('checkout')}</article>`;
    }

    /* ------------------------------------------------------ Доставка */

    function deliveryCard() {
      const p = st.data.delivery.prices;
      const h = st.data.delivery.hours;
      const read = `<ul class="rl-list">
          <li>☀️ ${trRu('Днём')} ${esc(h.from)}–${esc(h.to)}: <b>${esc(money(p.day))}</b> ${trRu('за поездку')}</li>
          <li>🌙 ${trRu('В другое время (сверхурочно)')}: <b>${esc(money(p.overtime))}</b></li>
          <li>🌅 ${trRu('К открытию в')} ${esc(h.open)}: <b>${esc(money(p.early))}</b></li></ul>`;
      const edit = st.data.canEdit ? `<details class="rl-edit"><summary>✏️ ${trRu('Изменить цены')}</summary>
        <form class="mk-form" data-rl-delivery>
          <label class="field"><span>${trRu('Днём, 11:00–18:00: ฿ за поездку')}</span><input class="search" type="number" name="price" min="0" max="100000" step="1" inputmode="numeric" required value="${esc(String(p.day))}"></label>
          <label class="field"><span>${trRu('В другое время (сверхурочно): ฿ за поездку')}</span><input class="search" type="number" name="overtime" min="0" max="100000" step="1" inputmode="numeric" required value="${esc(String(p.overtime))}"></label>
          <label class="field"><span>${trRu('К открытию в 10:00 (водитель выезжает за час): обычно ฿')}</span><input class="search" type="number" name="early" min="0" max="100000" step="1" inputmode="numeric" required value="${esc(String(p.early))}"></label>
          <button type="submit" class="btn btn--primary btn--small"${st.busy ? ' disabled' : ''}>${trRu('Сохранить')}</button>
          <p class="mk-tip">${trRu('Пункт о доставке в базе знаний поправится сам: старые цены заменятся на новые, и в переводах для сайта.')}</p>
        </form></details>` : '';
      return `<article class="card set-sec"><h4>🚚 ${trRu('Доставка по Пхукету')}</h4>
        <p class="mk-text">${trRu('Цена за одну поездку: привезти технику клиенту или забрать её в конце аренды (туда и обратно — две поездки). По ней считает калькулятор на сайте, её называют боты, она подставляется в бронь.')}</p>
        ${read}${edit}${status('delivery')}</article>`;
    }

    /* ------------------------------------------------ Предоплата брони */

    const stepText = (s) => (!s ? '—' : s.kind === 'pct' ? `${s.value}%` : s.kind === 'thb' ? money(s.value) : trRu('без предоплаты'));
    const periodText = (periods) => (periods || []).map((p) => `${p.from.slice(3, 5)}.${p.from.slice(0, 2)}–${p.to.slice(3, 5)}.${p.to.slice(0, 2)}`).join(', ');

    function prepayCard() {
      const p = st.data.prepay;
      const head = `<h4>💳 ${trRu('Предоплата брони')}</h4>
        <p class="mk-text">${trRu('Предоплата закрепляет технику за клиентом. Она вычитается из суммы аренды и не возвращается при отмене или переносе дат. Процент — от суммы аренды. Сезон брони — тот, в котором больше её дней.')}</p>`;
      if (!p.seasons.length) return `<article class="card set-sec">${head}<p class="note">⚠️ ${trRu('В «Прайсе» нет сезонов — предоплату считать не по чему. Добавьте сезоны в «Прайсе».')}</p></article>`;
      // Телефон: вместо таблицы с прокруткой вбок — короткий список по сезонам
      const cards = `<ul class="rl-pcards">${p.seasons.map((s) => `<li><span class="rl-dot" style="background:${esc(s.color || '#999')}"></span><b>${esc(trRu(s.name))}</b> <span class="muted jr-small">${esc(periodText(s.periods))}</span><br>
          ${trRu('Без предоплаты, если аренда до')} <b>${esc(s.freeDays)} ${trRu('дн.')}</b><br>
          ${[0, 1, 2].filter((i) => s.steps[i]).map((i) => `${'①②③'[i]} ${esc(stepText(s.steps[i]))}`).join(' → ')}</li>`).join('')}</ul>`;
      const table = st.prepayEdit ? prepayForm(p) : `${cards}<div class="table-wrap rl-ptable"><table class="fin-table rl-prepay">
        <thead><tr><th>${trRu('Сезон')}</th><th class="fin-num">${trRu('Без предоплаты, если аренда до')}</th><th>① ${trRu('Обычно')}</th><th>② ${trRu('Клиент просит')}</th><th>③ ${trRu('Последняя уступка')}</th></tr></thead>
        <tbody>${p.seasons.map((s) => `<tr>
          <td><span class="rl-dot" style="background:${esc(s.color || '#999')}"></span><b>${esc(trRu(s.name))}</b><div class="muted jr-small">${esc(periodText(s.periods))}</div></td>
          <td class="fin-num">${esc(s.freeDays)} ${trRu('дн.')}</td>
          ${[0, 1, 2].map((i) => `<td>${esc(stepText(s.steps[i]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
      const levels = `<ul class="rl-list">
          <li>🆕 <b>${trRu('Новый клиент')}</b> — ${trRu('с ①.')}</li>
          <li>⭐ <b>${trRu('Постоянный')}</b> — ${trRu('2 аренды и больше или метка «Постоянный» / VIP в CRM: сразу ②.')}</li>
          <li>🤝 <b>${trRu('Свой')}</b> — ${trRu('метка «Свой» в CRM: без предоплаты.')}</li>
          <li>⚠️ <b>${trRu('Проблемный')}</b> — ${trRu('метка «Проблемный» или «Чёрный список»: только ①, любая уступка — владельцу и админу.')}</li></ul>
        <p class="mk-text">${trRu('Ничего не блокируется. Портал подсказывает сумму в брони. Взяли меньше — выберите причину. Ниже последней ступени — бронь встаёт, а владелец и админ видят её в ⚠ и в «Финансы» → «Скидки».')}</p>`;
      const btn = st.data.canEdit && !st.prepayEdit ? `<div class="set-actions"><button type="button" class="btn btn--small" data-rl-prepay-edit>✏️ ${trRu('Изменить таблицу')}</button></div>` : '';
      const by = p.updatedAt ? `<p class="muted jr-small">${trRu('изменено')} ${esc(when(p.updatedAt))}${p.updatedBy ? ` · ${esc(p.updatedBy)}` : ''}</p>` : '';
      return `<article class="card set-sec">${head}${table}${btn}${levels}${by}${status('prepay')}</article>`;
    }

    function prepayForm(p) {
      const stepSel = (s, sid, i) => {
        const kind = s?.kind || '';
        const opts = [['', '—'], ['pct', '%'], ['thb', '฿'], ['none', trRu('без предоплаты')]]
          .map(([v, label]) => `<option value="${v}"${kind === v ? ' selected' : ''}>${esc(label)}</option>`).join('');
        return `<div class="rl-step"><select class="search" name="k_${esc(sid)}_${i}" aria-label="${esc(`${'①②③'[i]}`)}">${opts}</select>
          <input class="search" name="v_${esc(sid)}_${i}" inputmode="numeric" value="${s && s.kind !== 'none' ? esc(s.value) : ''}" placeholder="${kind === 'pct' ? '40' : '10000'}"></div>`;
      };
      const rows = p.seasons.map((s) => `<div class="rl-prow">
          <div class="rl-prow__name"><span class="rl-dot" style="background:${esc(s.color || '#999')}"></span><b>${esc(trRu(s.name))}</b> <span class="muted jr-small">${esc(periodText(s.periods))}</span></div>
          <label class="field"><span>${trRu('Без предоплаты, если аренда до (дней)')}</span><input class="search" name="d_${esc(s.id)}" type="number" min="0" max="90" step="1" inputmode="numeric" value="${esc(s.freeDays)}" required></label>
          <div class="rl-steps">${[0, 1, 2].map((i) => `<label class="field"><span>${'①②③'[i]} ${esc([trRu('Обычно'), trRu('Клиент просит'), trRu('Последняя уступка')][i])}</span>${stepSel(s.steps[i], s.id, i)}</label>`).join('')}</div>
        </div>`).join('');
      return `<form class="mk-form rl-pform" data-rl-prepay>
        <p class="mk-tip">${trRu('Ступень — процент от суммы аренды, сумма в батах или «без предоплаты». Каждая следующая — меньше предыдущей. После «без предоплаты» ступеней нет.')}</p>
        ${rows}
        <div class="set-actions"><button type="submit" class="btn btn--primary btn--small"${st.busy ? ' disabled' : ''}>${st.busy ? trRu('Сохраняю…') : trRu('Сохранить')}</button>
          <button type="button" class="btn btn--small" data-rl-prepay-cancel>${trRu('Отмена')}</button></div></form>`;
    }

    function readPrepay(form) {
      const el = form.elements;
      const seasons = {};
      for (const s of st.data.prepay.seasons) {
        const steps = [];
        for (let i = 0; i < 3; i++) {
          const kind = el[`k_${s.id}_${i}`].value;
          if (!STEP_KINDS.includes(kind)) continue;
          steps.push({ kind, value: kind === 'none' ? 0 : el[`v_${s.id}_${i}`].value });
          if (kind === 'none') break;
        }
        seasons[s.id] = { freeDays: el[`d_${s.id}`].value, steps };
      }
      return { seasons };
    }

    /* ------------------------------------------------------ Скидки */

    function discountCard() {
      const s = st.data.discounts;
      const reasons = s.reasons.filter((r) => r !== s.own);
      const read = `<ul class="rl-list">
          <li>${trRu('Скидку дают в договоре или брони: «Своя цена» — любая, хоть 0 ฿. Причина обязательна. Скидка ничего не держит: выдать можно сразу.')}</li>
          <li>💸 ${trRu('«Вне прайса»: скидка больше')} <b>${esc(s.approvePct)}%</b> ${trRu('и все «Свои» — владелец и админ видят в ⚠ и в «Финансы» → «Скидки».')}</li>
          <li>${trRu('Причины:')} ${esc([...reasons, s.own, trRu('Другое (с комментарием)')].join(', '))}</li></ul>`;
      const edit = st.data.canEdit ? `<details class="rl-edit"><summary>✏️ ${trRu('Изменить')}</summary>
        <form class="mk-form" data-rl-disc>
          <label class="field"><span>💸 ${trRu('«Вне прайса»: скидка больше,')} %</span><input class="search" name="approvePct" inputmode="decimal" value="${esc(s.approvePct)}"></label>
          <label class="field"><span>${trRu('Причины скидки (по одной в строке)')}</span><textarea class="search" name="reasons" rows="6">${esc(reasons.join('\n'))}</textarea></label>
          <p class="mk-tip">${trRu('Всегда есть ещё две причины: «Свои (сотрудники, знакомые)» — всегда в «Вне прайса», и «Другое» — с комментарием.')}</p>
          <button type="submit" class="btn btn--primary btn--small"${st.busy ? ' disabled' : ''}>${trRu('Сохранить')}</button></form></details>` : '';
      return `<article class="card set-sec"><h4>💸 ${trRu('Скидки')}</h4>${read}${edit}${status('disc')}</article>`;
    }

    /* ----------------------------------------------------- Агентам */

    function agentCard() {
      const s = st.data.discounts;
      const edit = st.data.canEdit ? `<form class="mk-form rl-inline" data-rl-agent>
          <label class="field"><span>🤝 ${trRu('Агент вне офиса даёт сам скидку до,')} %</span><input class="search" name="agentPct" inputmode="decimal" value="${esc(s.agentPct ?? 10)}"></label>
          <button type="submit" class="btn btn--primary btn--small"${st.busy ? ' disabled' : ''}>${trRu('Сохранить')}</button></form>` : '';
      return `<article class="card set-sec"><h4>🤝 ${trRu('Что агент решает сам')}</h4>
        <ul class="rl-list">
          <li>💸 ${trRu('Скидка до')} <b>${esc(s.agentPct ?? 10)}%</b> — ${trRu('сами, с причиной. Больше — бронь встаёт, а скидку одобряет владелец или админ. Отклонят — в брони цена по прайсу.')}</li>
          <li>💳 ${trRu('Предоплата: можно взять по ② («клиент просит»). Меньше — бронь встаёт, а решение за владельцем или админом: одобрить или попросить взять предоплату.')}</li>
          <li>📚 ${trRu('Сезоны и суммы предоплаты — в разделе «Деньги».')}</li></ul>
        ${edit}${status('agent')}</article>`;
    }

    /* ------------------------------------------------ Пункты (база знаний) */

    // Портал на английском или тайском: пункт — в переводе, если он есть (решение владельца 18.12); иначе русский текст
    function shown(x) {
      const t = x.tr?.[window.STAFF_LANG];
      return t?.title && t?.body ? t : x;
    }

    function kbCard(x, i, total) {
      const d = st.data;
      const where = [x.client && trRu('🤖 Клиентский бот'), x.staff && trRu('💬 Помощник'), x.site && trRu('🌐 Сайт')].filter(Boolean);
      const tags = where.map((w) => `<span class="set-badge set-badge--nodate">${esc(w)}</span>`).join(' ');
      let trLine = '';
      if (d.canEdit && x.site) {
        const miss = d.langs.filter((l) => !(x.tr[l]?.title && x.tr[l]?.body)).map((l) => KB_LANG[l] || l);
        trLine = miss.length ? ` <span class="warn jr-small">⚠️ ${trRu('нет перевода:')} ${esc(miss.join(', '))}</span>` : '';
      }
      const btns = d.canEdit ? `<span class="set-kb__btns">
            <button type="button" class="btn btn--small" data-rl-kb-move="${x.id}" data-dir="-1"${i === 0 || st.busy ? ' disabled' : ''} aria-label="${esc(trRu('Выше'))}" title="${esc(trRu('Выше'))}">↑</button>
            <button type="button" class="btn btn--small" data-rl-kb-move="${x.id}" data-dir="1"${i === total - 1 || st.busy ? ' disabled' : ''} aria-label="${esc(trRu('Ниже'))}" title="${esc(trRu('Ниже'))}">↓</button>
            <button type="button" class="btn btn--small" data-rl-kb-edit="${x.id}"${st.kbEdit ? ' disabled' : ''}>✏️ ${trRu('Изменить')}</button>
          </span>` : '';
      const by = x.updatedAt ? `<span class="muted jr-small">${trRu('изменено')} ${esc(when(x.updatedAt))}${x.updatedBy ? ` · ${esc(x.updatedBy)}` : ''}</span>` : '';
      return `<article class="card set-kb${isNew(x.updatedAt) ? ' rl-kb--new' : ''}">
        <div class="set-kb__head"><b>${isNew(x.updatedAt) ? '🆕 ' : ''}${esc(x.icon ? `${x.icon} ` : '')}${esc(shown(x).title)}</b>${btns}</div>
        <p class="set-kb__body">${esc(shown(x).body)}</p>
        ${tags || trLine ? `<div class="set-kb__tags">${tags}${trLine}</div>` : ''}
        ${by}
      </article>`;
    }

    function kbForm(x) {
      const d = st.data;
      const v = x || { icon: '', title: '', body: '', client: true, staff: true, site: false, tr: {}, section: st.kbNewSec };
      const box = (name, on, label) => `<label class="check"><input type="checkbox" name="${name}"${on ? ' checked' : ''}> ${label}</label>`;
      const trFields = d.langs.map((l) => `<div class="set-kb__lang"><b>${esc(KB_LANG[l] || l)}</b>
          <label class="field"><span>${trRu('Заголовок')}</span><input class="search" name="tr_${l}_title" maxlength="120" value="${esc(v.tr[l]?.title || '')}"></label>
          <label class="field"><span>${trRu('Текст')}</span><textarea class="search" name="tr_${l}_body" rows="3" maxlength="4000">${esc(v.tr[l]?.body || '')}</textarea></label></div>`).join('');
      const secSel = `<select class="search" name="section">${SECTIONS.map(([id, icon]) => `<option value="${id}"${v.section === id ? ' selected' : ''}>${icon} ${esc(secName(id))}</option>`).join('')}</select>`;
      return `<form class="card set-sec set-kb set-kb--edit mk-form" data-rl-kb-form="${x ? x.id : ''}">
        <h4>${x ? `✏️ ${trRu('Изменить пункт')}` : `＋ ${trRu('Новый пункт')}`}</h4>
        <div class="set-kb__row">
          <label class="field set-kb__icon"><span>${trRu('Значок')}</span><input class="search" name="icon" maxlength="8" value="${esc(v.icon)}" placeholder="🚚"></label>
          <label class="field"><span>${trRu('Заголовок')}</span><input class="search" name="title" maxlength="120" required value="${esc(v.title)}"></label>
        </div>
        <label class="field"><span>${trRu('Раздел')}</span>${secSel}</label>
        <label class="field"><span>${trRu('Текст (по-русски)')}</span><textarea class="search" name="body" rows="4" maxlength="4000" required>${esc(v.body)}</textarea></label>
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
        ${d.ai ? '' : `<p class="note">⚠️ ${trRu('ИИ сейчас недоступен (нет ключа или исчерпан лимит) — переводы для сайта впишите руками, иначе на других языках сайта пункта не будет.')}</p>`}
        <div class="set-actions"><button type="submit" class="btn btn--primary btn--small"${st.busy ? ' disabled' : ''}>${st.busy ? trRu('Сохраняю…') : trRu('Сохранить')}</button>
          <button type="button" class="btn btn--small" data-rl-kb-cancel>${trRu('Отмена')}</button>
          ${x && !x.key ? `<button type="button" class="btn btn--small btn--danger-text" data-rl-kb-del="${x.id}">🗑 ${trRu('Удалить')}</button>` : ''}</div>
        ${status('kbform')}
      </form>`;
    }

    /* ------------------------------------------------------ Журнал */

    function renderLog() {
      const log = st.data.log || [];
      if (!log.length) return '';
      const rows = log.map((x) => `<li${isNew(x.at) ? ' class="rl-log--new"' : ''}><span class="muted jr-small">${esc(when(x.at))}${x.by ? ` · ${esc(x.by)}` : ''}</span><br>
          ${secIcon(x.section)} <b>${esc(x.title)}</b> — ${esc(x.what)}</li>`).join('');
      return `<details class="card set-sec rl-log"><summary>🕘 ${trRu('Журнал изменений')} (${log.length})</summary><ul class="rl-loglist">${rows}</ul></details>`;
    }

    /* ------------------------------------------------------ События */

    /** Сохранить и перечитать вкладку: ответ — все правила с журналом */
    async function save(where, fn, okText) {
      if (st.busy) return false;
      st.busy = true;
      ctx.rerender();
      let ok = false;
      try {
        const r = await fn();
        st.data = r && r.items && r.log ? r : await api('/rules');
        st.msg = okText ? { where, kind: 'ok', text: typeof okText === 'function' ? okText(r) : okText } : null;
        ok = true;
      } catch (err) {
        st.msg = { where, kind: 'error', text: errText(err) };
      }
      st.busy = false;
      ctx.rerender();
      return ok;
    }

    function onClick(event) {
      const el = event.target;
      if (!el.closest?.('.rl')) return false;
      const sec = el.closest('[data-rl-sec]');
      if (sec) {
        st.sec = sec.dataset.rlSec;
        store.set(SEC_KEY, st.sec);
        st.msg = null;
        ctx.rerender();
        return true;
      }
      if (el.closest('[data-rl-seen]')) {
        st.seenAt = new Date().toISOString();
        store.set(SEEN_KEY, st.seenAt);
        ctx.rerender();
        return true;
      }
      const kbEdit = el.closest('[data-rl-kb-edit]');
      if (kbEdit) {
        if (kbEdit.dataset.rlKbEdit === 'new') {
          st.kbEdit = 'new';
          st.kbNewSec = kbEdit.dataset.sec || 'other';
        } else st.kbEdit = Number(kbEdit.dataset.rlKbEdit);
        st.msg = null;
        ctx.rerender();
        return true;
      }
      if (el.closest('[data-rl-kb-cancel]')) { st.kbEdit = null; st.msg = null; ctx.rerender(); return true; }
      const move = el.closest('[data-rl-kb-move]');
      if (move) {
        const item = st.data.items.find((x) => x.id === Number(move.dataset.rlKbMove));
        save(`kb-${item?.section || 'other'}`, () => api('/kb/move', { body: { id: Number(move.dataset.rlKbMove), dir: Number(move.dataset.dir) } }), null);
        return true;
      }
      const del = el.closest('[data-rl-kb-del]');
      if (del) {
        if (!window.confirm(trRu('Удалить пункт? Боты и сайт перестанут о нём говорить.'))) return true;
        const item = st.data.items.find((x) => x.id === Number(del.dataset.rlKbDel));
        save(`kb-${item?.section || 'other'}`, () => api('/kb/delete', { body: { id: Number(del.dataset.rlKbDel) } }), trRu('Пункт удалён.'))
          .then((ok) => { if (ok) { st.kbEdit = null; ctx.rerender(); } });
        return true;
      }
      const day = el.closest('[data-rl-day-del]');
      if (day) {
        save('dayoff', () => api('/rules/days-off', { body: { date: day.dataset.rlDayDel, on: false } }), trRu('Сохранено.'));
        return true;
      }
      if (el.closest('[data-rl-prepay-edit]')) { st.prepayEdit = true; st.msg = null; ctx.rerender(); return true; }
      if (el.closest('[data-rl-prepay-cancel]')) { st.prepayEdit = false; st.msg = null; ctx.rerender(); return true; }
      return false;
    }

    function onSubmit(event) {
      const form = event.target;
      if (!form.closest?.('.rl')) return false;
      event.preventDefault();
      const el = form.elements;
      if (form.matches('[data-rl-checkout]')) {
        save('checkout', () => api('/rules/checkout', { body: { time: el.time.value } }), trRu('Сохранено.'));
        return true;
      }
      if (form.matches('[data-rl-dayoff]')) {
        save('dayoff', () => api('/rules/days-off', { body: { date: el.date.value, on: true } }), trRu('Сохранено. Бот говорит об этом сразу.'));
        return true;
      }
      if (form.matches('[data-rl-delivery]')) {
        save('delivery', () => api('/kb/delivery', { body: { price: Number(el.price.value), overtime: Number(el.overtime.value), early: Number(el.early.value) } }),
          (r) => `${trRu('Сохранено. Боты берут новую цену сразу, сайт — в течение пары минут.')}${r?.kbMissing ? ` ${trRu('Старую цену в базе знаний не нашёл — проверьте пункт о доставке сами.')}` : ''}`);
        return true;
      }
      if (form.matches('[data-rl-disc]')) {
        save('disc', () => api('/rules/discounts', { body: { approvePct: el.approvePct.value, reasons: el.reasons.value } }), trRu('Сохранено.'));
        return true;
      }
      if (form.matches('[data-rl-agent]')) {
        save('agent', () => api('/rules/discounts', { body: { agentPct: el.agentPct.value } }), trRu('Сохранено.'));
        return true;
      }
      if (form.matches('[data-rl-prepay]')) {
        save('prepay', () => api('/rules/prepay', { body: readPrepay(form) }), trRu('Сохранено. Новые брони считаются по новой таблице.'))
          .then((ok) => { if (ok) { st.prepayEdit = false; ctx.rerender(); } });
        return true;
      }
      if (form.matches('[data-rl-kb-form]')) {
        const tr = Object.fromEntries(st.data.langs.map((l) => [l, { title: el[`tr_${l}_title`].value, body: el[`tr_${l}_body`].value }]));
        const body = {
          id: form.dataset.rlKbForm ? Number(form.dataset.rlKbForm) : null, icon: el.icon.value, title: el.title.value, body: el.body.value, section: el.section.value,
          client: el.client.checked, staff: el.staff.checked, site: el.site.checked, tr, retranslate: el.retranslate.checked
        };
        st.msg = el.site.checked ? { where: 'kbform', kind: 'ok', text: trRu('Сохраняю и перевожу для сайта…') } : null;
        save(`kb-${body.section}`, () => api('/kb/save', { body }), (r) => (r?.trError
          ? `${trRu('Сохранено.')} ${trRu('Перевести для сайта не получилось — сохраните ещё раз позже или впишите перевод руками.')}`
          : trRu('Сохранено. Боты отвечают по новому тексту сразу, на сайте — в течение пары минут.')))
          .then((ok) => {
            if (!ok) { st.msg = { ...st.msg, where: 'kbform' }; ctx.rerender(); return; }
            st.kbEdit = null;
            // Пункт перенесли в другой раздел, а смотрим один раздел — открыть тот, куда перенесли
            if (st.sec !== 'all' && st.sec !== body.section) { st.sec = body.section; store.set(SEC_KEY, st.sec); }
            ctx.rerender();
          });
        return true;
      }
      return false;
    }

    /** Есть ли непрочитанные изменения (значок на вкладке) */
    const hasNew = () => Boolean(st.data) && (unseen().length > 0 || st.data.items.some((x) => isNew(x.updatedAt)));

    return { load, render, onClick, onSubmit, canRefresh, setSection, hasNew };
  }

  window.STAFF_RULES = { create };
}());
