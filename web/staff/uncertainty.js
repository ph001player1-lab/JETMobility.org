/*
 * 🎯 Неуверенность данных (решение владельца 14.12; сервер — server/src/uncertainty.js).
 * Блок «Цель — 0» во вкладке «🔎 Аналитик» (владелец и админ) и в «Финансах» (владелец, админ, бухгалтер):
 *  - сумма в ฿, за которой стоят открытые вопросы Аналитика (каждые деньги — один раз), по причинам;
 *  - вопросы без суммы — числом; «не нашли оплату» — отдельной строкой, не в сумме;
 *  - владельцу и админу ещё ⚠ ошибки и предупреждения и пустые поля карточек;
 *  - движение: к 1-му числу, неделю и день назад, линия за 90 дней.
 * Любая строка раскрывается; вопрос открывается окном карточки Аналитика, аренда — окном аренды.
 * Тексты — trRu (словари tr.<язык>.js).
 */
(function () {
  'use strict';

  const REASONS = {
    pay: 'Приход не привязан к аренде',
    expense: 'Расход не привязан к машине',
    money: 'Деньги закончившейся аренды не сходятся',
    cash: 'Деньги в сообщении группы, в портале записи нет',
    twin: 'Возможно, одни и те же деньги записаны дважды',
    invpay: 'Выплата инвестору — непонятно кому',
    obs_amount: 'Наблюдатель записал сумму не так',
    obs_where: 'Наблюдатель записал деньги не на ту машину или операцию',
    booking_days: 'Даты брони разные — сумма за лишние или недостающие дни'
  };
  const NO_SUM = {
    status: 'статусы машин', obs: 'записи Наблюдателя', link: 'привязка заявок', merge: 'объединить заявки',
    field: 'поля карточек', fleet: 'парк и Автопрокат', act: 'действия по сообщениям'
  };
  const MONEY_WORD = { deposit: 'залог', rent: 'аренда', delivery: 'доставка' };
  const WHAT_WORD = { kind: 'вид операции', plate: 'машина', plateFrom: 'машина «откуда»', plateTo: 'машина «куда»', parts: 'машины по дням' };
  const FIN_KINDS = new Set(['pay', 'expense', 'money', 'twin', 'cash', 'invpay']);
  const STALE_MS = 2 * 60 * 1000;

  function create(ctx) {
    const { api, esc } = ctx;
    const tr = (s, p) => window.trRu(s, p);
    const st = { data: null, loading: false, failed: false, at: 0, open: new Set(), seq: 0 };
    const fmt = new Intl.NumberFormat(window.STAFF_LOCALE || 'ru-RU', { maximumFractionDigits: 0 });
    const fmtTime = new Intl.DateTimeFormat(window.STAFF_LOCALE || 'ru-RU', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' });
    const num = (n) => fmt.format(Math.round(n || 0));
    const thb = (n) => `${num(n)} ฿`;
    const ddmm = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '—');
    const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${thb(Math.abs(n))}`;
    const pct = (now, was) => (was > 0 ? Math.round(((now - was) / was) * 100) : null);
    const boss = () => ['owner', 'admin'].includes(ctx.role?.());

    async function load() {
      const seq = ++st.seq;
      st.loading = true;
      try {
        const data = await api('/uncertainty');
        if (seq !== st.seq) return;
        st.data = data;
        st.failed = false;
        st.at = Date.now();
      } catch {
        if (seq !== st.seq) return;
        st.failed = !st.data;
      }
      st.loading = false;
      ctx.rerender();
    }
    /** Данных нет или они старше 2 минут — загрузить (экран рисуется со старыми, пока идёт загрузка) */
    function ensure() {
      if (st.loading) return;
      if (!st.data || Date.now() - st.at > STALE_MS) load();
    }

    /** Линия за 90 дней: сумма неуверенности по дням (цель — ноль внизу) */
    function spark(history) {
      const pts = (history || []).filter((h) => h && Number.isFinite(h.thb));
      if (pts.length < 2) return '';
      const w = 240;
      const h = 44;
      const max = Math.max(1, ...pts.map((p) => p.thb));
      const x = (i) => Math.round((i / (pts.length - 1)) * (w - 4)) + 2;
      const y = (v) => Math.round(h - 4 - (v / max) * (h - 10));
      const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(p.thb)}`).join(' ');
      const last = pts[pts.length - 1];
      return `<figure class="unc-spark" aria-label="${esc(tr('Неуверенность по дням'))}">
        <svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img"><title>${esc(tr('Неуверенность по дням'))}</title>
          <line x1="2" y1="${h - 4}" x2="${w - 2}" y2="${h - 4}" class="unc-spark__zero"/>
          <path d="${line}" class="unc-spark__line"/>
          <circle cx="${x(pts.length - 1)}" cy="${y(last.thb)}" r="3" class="unc-spark__dot"/>
        </svg>
        <figcaption class="muted jr-small">${esc(ddmm(pts[0].day))} — ${esc(ddmm(last.day))} · ${esc(tr('максимум'))} ${esc(thb(max))}</figcaption>
      </figure>`;
    }

    /** Движение суммы: к 1-му числу, неделю и день назад */
    function trendLine(d) {
      const t = d.trend || {};
      const bits = [];
      const add = (label, v) => {
        if (!v || v.day === d.day) return;
        const p = pct(d.thb, v.thb);
        bits.push(`<span class="unc-tr${d.thb < v.thb ? ' is-good' : d.thb > v.thb ? ' is-bad' : ''}">${esc(label)} ${esc(ddmm(v.day))}: ${esc(thb(v.thb))} → ${esc(signed(d.thb - v.thb))}${p != null && p !== 0 ? ` (${p > 0 ? '+' : '−'}${Math.abs(p)} %)` : ''}</span>`);
      };
      add(tr('на'), t.monthStart);
      add(tr('неделю назад,'), t.weekAgo);
      add(tr('вчера,'), t.yesterday);
      return bits.length ? `<p class="unc-trend">${bits.join(' · ')}</p>` : `<p class="muted jr-small">${esc(tr('История копится с сегодняшнего дня: завтра будет видно движение.'))}</p>`;
    }

    /** Почему у вопроса такая сумма */
    function whyOf(it) {
      const v = it.vars || {};
      if (it.reason === 'pay') return [ddmm(v.day), v.who].filter(Boolean).join(' · ');
      if (it.reason === 'expense') return [ddmm(v.day), v.category].filter(Boolean).join(' · ');
      if (it.reason === 'money') {
        return [['договор', v.contract], ['группа', v.group], ['портал', v.received], ['бухгалтер', v.acc]]
          .filter(([, n]) => n !== null && n !== undefined).map(([k, n]) => `${tr(k)} ${thb(n)}`).join(' · ');
      }
      if (it.reason === 'invpay') return ddmm(v.day);
      if (it.reason === 'cash') return `${num(v.amount)} ${v.currency === 'THB' ? '฿' : v.currency}`;
      if (it.reason === 'twin') return `${tr('портал')} ${thb(v.portal)} · ${tr('отчёт группы')} ${thb(v.group)}`;
      if (it.reason === 'obs_amount') return (v.what || []).map((k) => tr(MONEY_WORD[k] || k)).join(', ');
      if (it.reason === 'obs_where') return (v.what || []).map((k) => tr(WHAT_WORD[k] || k)).join(', ');
      if (it.reason === 'booking_days') return tr('разница {d} дн. · бронь {sum} за {n} дн.', { d: v.days, sum: thb(v.total), n: v.portalDays });
      return '';
    }
    const canOpen = (it) => boss() || FIN_KINDS.has(it.kind);

    function reasonRows(d) {
      return (d.parts || []).map((p) => {
        const key = `r:${p.reason}`;
        const open = st.open.has(key);
        const items = open ? `<ul class="unc-items">${d.items.filter((x) => x.reason === p.reason).map((it) => {
          const label = `${it.plate ? `#${it.plate}` : ''}${it.model ? ` ${it.model}` : ''}`.trim() || tr('без машины');
          const why = whyOf(it);
          const go = canOpen(it) ? '<span class="unc-item__go" aria-hidden="true">›</span>' : '';
          const body = `<b>${esc(thb(it.thb))}</b> <span>${esc(label)}</span>${go}${why ? `<small class="muted">${esc(why)}</small>` : ''}`;
          return `<li>${canOpen(it) ? `<button type="button" class="unc-item" data-unc-hyp="${it.hyp}">${body}</button>` : `<span class="unc-item">${body}</span>`}</li>`;
        }).join('')}</ul>` : '';
        return `<li class="unc-row">
          <button type="button" class="unc-row__top" data-unc-open="${esc(key)}" aria-expanded="${open}">
            <span>${esc(tr(REASONS[p.reason] || p.reason))} <span class="muted">(${p.n})</span></span><b>${esc(thb(p.thb))}</b><span class="muted" aria-hidden="true">${open ? '▴' : '▾'}</span>
          </button>${items}</li>`;
      }).join('');
    }

    function notFoundRow(d) {
      const nf = d.notFound;
      if (!nf) return '';
      const open = st.open.has('nf');
      const rows = open && nf.rows.length ? `<ul class="unc-items">${nf.rows.map((r) => {
        const body = `<b>${esc(thb(r.missing))}</b> <span>#${esc(r.plate)} ${esc(r.model)}</span>${r.id ? '<span class="unc-item__go" aria-hidden="true">›</span>' : ''}<small class="muted">${esc(ddmm(r.fromDay))}–${esc(ddmm(r.toDay))} · ${esc(tr('ждали'))} ${esc(thb(r.expected))} · ${esc(tr('пришло'))} ${esc(thb(r.received))}${r.noPrice ? ` · ${esc(tr('цены в договоре нет — по тарифу'))}` : ''}</small>`;
        return `<li>${r.id ? `<button type="button" class="unc-item" data-unc-deal="${r.id}">${body}</button>` : `<span class="unc-item">${body}</span>`}</li>`;
      }).join('')}</ul>${nf.n > nf.rows.length ? `<p class="muted jr-small">${esc(tr('Показаны {n} самых крупных из {all}', { n: nf.rows.length, all: nf.n }))}</p>` : ''}` : '';
      return `<li class="unc-row unc-row--nf">
        <button type="button" class="unc-row__top" data-unc-open="nf" aria-expanded="${open}"${nf.n ? '' : ' disabled'}>
          <span>${esc(tr('Не нашли оплату за аренды ({days} дн.)', { days: nf.days }))} <span class="muted">(${nf.n})</span></span><b>${esc(thb(nf.thb))}</b><span class="muted" aria-hidden="true">${nf.n ? (open ? '▴' : '▾') : ''}</span>
        </button>
        <p class="muted jr-small">${esc(tr('Не входит в сумму: часть — настоящий долг клиента, часть — ошибка в данных.'))}${nf.noPrice ? ` ${esc(tr('Без цены в договоре: {n}.', { n: nf.noPrice }))}` : ''}</p>${rows}</li>`;
    }

    function noSumLine(d) {
      const by = Object.entries(d.noSum?.byKind || {});
      if (!by.length) return '';
      return `<li class="unc-row unc-row--plain"><span>${esc(tr('Вопросы без суммы'))}: ${esc(by.map(([k, n]) => `${tr(NO_SUM[k] || k)} — ${n}`).join(', '))}</span><b>${esc(num(d.noSum.n))}</b></li>`;
    }

    /** where: 'analyst' (владелец и админ) | 'finance' (ещё бухгалтер — только денежная часть) */
    function render(where = 'analyst') {
      ensure();
      const d = st.data;
      if (!d) return st.failed ? '' : `<section class="card unc"><p class="muted">${esc(tr('Считаем неуверенность данных…'))}</p></section>`;
      const full = d.full && where === 'analyst';
      const g = d.goal;
      const tiles = [
        full && g ? `<button type="button" class="unc-t${g.errors || g.warnings ? ' is-hot' : ' is-zero'}" data-unc-go="overview"><b>${esc(num(g.errors))} / ${esc(num(g.warnings))}</b><small>⚠ ${esc(tr('ошибки / предупреждения'))}</small></button>` : '',
        full && g ? `<button type="button" class="unc-t${g.missing ? '' : ' is-zero'}" data-unc-go="missing"><b>${esc(num(g.missing))}</b><small>🧩 ${esc(tr('пустых полей у {n} машин', { n: num(g.carsMissing) }))}</small></button>` : '',
        `<div class="unc-t unc-t--main${d.thb ? ' is-hot' : ' is-zero'}"><b>${esc(thb(d.thb))}</b><small>💰 ${esc(tr('неуверенность данных'))}${full && d.noSum?.n ? ` · ${esc(tr('+{n} вопросов без суммы', { n: d.noSum.n }))}` : ''}</small></div>`,
        `<button type="button" class="unc-t unc-t--nf${d.notFound?.thb ? '' : ' is-zero'}" data-unc-open="nf"><b>${esc(thb(d.notFound?.thb || 0))}</b><small>🔍 ${esc(tr('не нашли оплату (отдельно)'))}</small></button>`
      ].join('');
      const lead = full
        ? tr('Цель Аналитика — ноль: без ошибок и предупреждений, без пустых полей, без денег, в которых не уверены. Сумма — деньги за открытыми вопросами Аналитика, каждые деньги считаются один раз.')
        : tr('Цель — ноль: деньги, в которых портал, группа, договор и бухгалтер не сходятся или которые не к чему привязать. Каждые деньги считаются один раз. Ответ на вопрос убирает его сумму.');
      const time = d.at ? fmtTime.format(new Date(d.at)) : '';
      return `<section class="card unc" id="unc-${where}">
        <div class="unc__head"><h3>🎯 ${esc(tr('Цель — 0'))}</h3>${time ? `<span class="muted jr-small">${esc(tr('посчитано в {t}', { t: time }))}</span>` : ''}</div>
        <p class="muted jr-small">${esc(lead)}</p>
        <div class="unc-tiles">${tiles}</div>
        ${trendLine(d)}
        ${spark(d.history)}
        <ul class="unc-rows">${reasonRows(d)}${full ? noSumLine(d) : ''}${notFoundRow(d)}</ul>
        ${!d.thb && !d.notFound?.thb ? `<p class="ok-line">✅ ${esc(tr('Денег под вопросом нет'))}</p>` : ''}
      </section>`;
    }

    function onClick(event) {
      const el = event.target;
      if (!el.closest('.unc')) return false;
      const open = el.closest('[data-unc-open]');
      if (open) {
        const k = open.dataset.uncOpen;
        if (st.open.has(k)) st.open.delete(k); else st.open.add(k);
        ctx.rerender();
        return true;
      }
      const hyp = el.closest('[data-unc-hyp]');
      if (hyp) { ctx.openCard(Number(hyp.dataset.uncHyp)); return true; }
      const deal = el.closest('[data-unc-deal]');
      if (deal) { ctx.openDeal(Number(deal.dataset.uncDeal)); return true; }
      const go = el.closest('[data-unc-go]');
      if (go) {
        if (go.dataset.uncGo === 'missing') document.querySelector('.an-missing')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        else ctx.goTab?.(go.dataset.uncGo);
        return true;
      }
      return false;
    }

    /** После ответа на вопрос — пересчитать */
    const refresh = () => { st.at = 0; load(); };

    return { load, render, onClick, refresh, data: () => st.data };
  }

  window.STAFF_UNC = { create };
})();
