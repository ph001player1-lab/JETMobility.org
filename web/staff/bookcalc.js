/*
 * «🧮 Расчёт» брони — один вид везде: форма брони («＋ Операция»), карточка в «Операциях»,
 * карточка брони в «Парке» и карточка заявки.
 *
 * build(form, quote, prepaid) — тот же расчёт, что на сервере (server/src/bookingExtras.js → bookingCalc),
 *   для формы, пока бронь не сохранена: аренда по сезонам «Прайса», допы, итого, предоплата, залог,
 *   сколько взять при доставке (выдаче). prepaid: null — предоплату ещё не вписали.
 * html(calc, h) — блок; h: { t, esc, money, seasonName }.
 */
(function () {
  'use strict';

  const amount = (v) => Number(String(v ?? '').replace(/[^\d.]/g, '')) || 0;
  const HELMET_PRICE = { 500: 500, 800: 800 };

  /** Шлемы из формы: { n, per, thb, free, note }; цена не выбрана — per: null */
  function helmetsOf(f) {
    const n = Math.min(4, Math.round(amount(f.helmets)));
    if (!n) return null;
    if (f.helmetMode === 'free') return { n, per: 0, thb: 0, free: f.helmetFreeReason || 'other', note: String(f.helmetFreeNote || '').trim() };
    const per = f.helmetMode === 'own' ? Math.round(amount(f.helmetPrice)) : HELMET_PRICE[f.helmetMode] || 0;
    return per ? { n, per, thb: n * per, free: null, note: '' } : { n, per: null, thb: 0, free: null, note: '' };
  }

  function build(f, quote, prepaid) {
    const rent = Math.round(amount(f.total));
    const delivery = f.handover === 'delivery';
    const extras = [];
    if (delivery) extras.push({ key: 'delivery', thb: Math.round(amount(f.deliveryFee)), time: f.deliveryTime || '' });
    if (f.returnPickup === 'yes') extras.push({ key: 'pickup', thb: Math.round(amount(f.returnFee)), time: f.returnTime || '' });
    const h = helmetsOf(f);
    if (h) extras.push({ key: 'helmets', ...h });
    const extrasThb = extras.reduce((a, e) => a + (e.thb || 0), 0);
    const total = rent + extrasThb;
    const paid = prepaid === null || prepaid === undefined ? null : Math.max(0, Math.round(prepaid));
    const dep = Math.round(amount(f.deposit));
    const cur = f.depositCur || 'THB';
    const thbDep = dep && cur === 'THB' ? dep : 0;
    const collect = Math.max(0, total + thbDep - (paid || 0));
    const list = quote?.parts?.length ? quote.total : null;
    return {
      days: quote?.days || null, tierLabel: quote?.tierLabel || null, parts: quote?.parts || [], list, rent,
      discount: list && rent < list ? list - rent : 0, extras, extrasThb, total,
      prepaid: paid, prepaidMethod: paid ? f.payMethod || null : null, onsite: paid === 0,
      deposit: dep, depositCur: dep ? cur : null,
      collect, collectDeposit: Math.min(thbDep, collect), collectForeign: dep && cur !== 'THB' ? { amount: dep, cur } : null,
      handover: delivery ? 'delivery' : f.handover || ''
    };
  }

  const SIGN = { USD: '$', EUR: '€', USDT: '₮' };
  const foreign = (n, cur) => (cur === 'RUB' ? `${n} ₽` : `${SIGN[cur] || ''}${n}${SIGN[cur] ? '' : ` ${cur}`}`);
  const dm = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : '');

  function html(c, h) {
    if (!c) return '';
    const { t, esc, money } = h;
    const season = (p) => (h.seasonName ? h.seasonName(p.season || '—') : p.season || '—');
    const rows = [];
    const row = (label, value, cls = '') => rows.push(`<tr${cls ? ` class="${cls}"` : ''}><td>${label}</td><td>${value}</td></tr>`);
    // Аренда: сутки, ступень цены, сезоны (как в калькуляторе)
    const head = [t('bk.c.rent', { days: c.days || '—' }), c.tierLabel ? t('bk.c.tier', { tier: c.tierLabel }) : ''].filter(Boolean).join(' · ');
    rows.push(`<tr class="bk-calc__h"><td colspan="2">${esc(head)}</td></tr>`);
    for (const p of c.parts || []) {
      row(`<i class="bk-calc__dot" style="background:${esc(p.color || '#8a96a8')}"></i>${esc(season(p))} <small>${esc(dm(p.from))}${p.days > 1 ? `–${esc(dm(p.to))}` : ''}</small>`,
        `${esc(`${p.days} × ${money(p.price)}`)} = <b>${esc(money(p.sum))}</b>`);
    }
    if (c.parts?.length && c.list !== null && c.list !== c.rent) {
      row(esc(t('bk.c.list')), esc(money(c.list)));
      row(`<b>${esc(t('bk.c.agreed'))}</b>`, `<b>${esc(money(c.rent))}</b>${c.discount ? ` <span class="muted">(−${esc(money(c.discount))})</span>` : ''}`);
    } else if (!c.parts?.length || c.parts.length > 1) row(`<b>${esc(t('bk.c.rentSum'))}</b>`, `<b>${esc(money(c.rent))}</b>`);
    if (!c.parts?.length) rows.push(`<tr><td colspan="2" class="muted jr-small">${esc(t('bk.c.noList'))}</td></tr>`);
    // Допы: доставка, забор, шлемы
    for (const e of c.extras || []) {
      if (e.key === 'delivery' || e.key === 'pickup') {
        row(`${e.key === 'delivery' ? '🚚' : '🔙'} ${esc(t(e.key === 'delivery' ? 'bk.c.delivery' : 'bk.c.pickup'))}${e.time ? ` <small>${esc(e.time)}</small>` : ''}`,
          esc(e.thb ? money(e.thb) : t('bk.c.free')));
      } else if (e.key === 'helmets') {
        const v = e.free ? `${t('bk.c.free')} (${t(`bk.hf.${e.free}`)}${e.note ? `: ${e.note}` : ''})`
          : e.per ? `${e.n} × ${money(e.per)} = ${money(e.thb)}` : t('bk.c.noPrice');
        row(`🪖 ${esc(t('bk.c.helmets', { n: e.n }))}`, esc(v));
      }
    }
    row(`<b>${esc(t('bk.c.total'))}</b>`, `<b>${esc(money(c.total))}</b>`, 'bk-calc__sum');
    // Предоплата, залог, сколько взять при доставке (выдаче)
    const method = c.prepaidMethod ? ` · ${t(`op.pay.${c.prepaidMethod}`)}` : '';
    row(`💳 ${esc(t('bk.c.prepaid'))}`, esc(c.prepaid === null ? '—' : c.onsite ? t('bk.c.onsite') : `−${money(c.prepaid)}${method}`));
    if (c.deposit) row(`🔒 ${esc(t('bk.c.deposit'))}`, esc(c.depositCur && c.depositCur !== 'THB' ? foreign(c.deposit, c.depositCur) : money(c.deposit)));
    const where = c.handover === 'delivery' ? 'bk.c.collectDelivery' : c.handover === 'pickup' ? 'bk.c.collectPickup' : 'bk.c.collect';
    const extra = [c.collectDeposit ? t('bk.c.withDep', { sum: money(c.collectDeposit) }) : ''].filter(Boolean).join('');
    row(`💵 <b>${esc(t(where))}</b>`, `<b>${esc(money(c.collect))}</b>${extra ? ` <span class="muted">(${esc(extra)})</span>` : ''}${c.collectForeign ? ` + <b>${esc(foreign(c.collectForeign.amount, c.collectForeign.cur))}</b> <span class="muted">(${esc(t('bk.c.depShort'))})</span>` : ''}`, 'bk-calc__collect');
    // Комиссия агента — сервер присылает только владельцу, админу и самому агенту
    if (c.commission) {
      const cm = c.commission;
      // «Своя цена»: агенту — аренда минус доля компании (прайс × (100 − %))
      row(`🤝 ${esc(t('bk.c.commission', { name: cm.name || '' }))}`, esc(cm.own
        ? `${money(cm.base)} − ${t('bk.c.share', { pct: 100 - (cm.percent || 0) })} ${money(cm.share)} = ${money(cm.amount)}`
        : `${cm.percent}% × ${money(cm.base)} = ${money(cm.amount)}`), 'bk-calc__com');
    }
    return `<div class="bk-calc"><b class="bk-calc__title">🧮 ${esc(t('bk.c.title'))}</b>
      <table class="bk-calc__t"><tbody>${rows.join('')}</tbody></table>
      ${c.live ? `<p class="muted jr-small">${esc(t('bk.c.live'))}</p>` : ''}</div>`;
  }

  window.STAFF_BOOKCALC = { build, html, helmetsOf };
})();
