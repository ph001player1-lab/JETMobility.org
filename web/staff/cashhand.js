/*
 * «Не сдано»: наличные, которые сотрудники приняли, а бухгалтер ещё не внесла (сервер — server/src/cashOnHand.js,
 * вопросы в группу — cashAsk.js). Один список для «Баланса» (владелец и админ) и «Финансов» бухгалтера.
 * По людям: кто и сколько всего, под ним — машина, за что, с какого дня и что ответили на вопрос бота.
 */
(function () {
  'use strict';

  const WHAT = { booking: 'бронь', issue: 'выдача', return: 'возврат', changed: 'замена', extension: 'продление', payment: 'оплата' };
  const ddmm = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '—');

  /** Что ответили: { text, tone } */
  function saidOf(x, tr) {
    const s = x.said;
    if (!s) return null;
    if (s.acc === 'no') return { text: tr('ответ: деньги сданы, но бухгалтер их не получала'), bad: true };
    if (s.state === 'given') return { text: s.accAskedAt ? tr('ответ: деньги сданы, спросили бухгалтера') : tr('ответ: деньги сданы, бухгалтер ещё не внесла') };
    if (s.state === 'with_me') return { text: tr('ответ: деньги ещё у себя') };
    if (s.state === 'not_received') return { text: tr('ответ: этих денег не было'), bad: true };
    if (s.accAskedAt) return { text: tr('спросили бухгалтера, ответа нет') };
    return { text: tr('спросили в группе, ответа нет') };
  }

  /** items — с сервера; money(n) — сумма в валюте экрана (HTML не нужен) */
  function render(items, { esc, tr, money, since }) {
    if (!items?.length) return `<p class="muted jr-small">${tr('Все наличные сданы.')}</p>`;
    const people = new Map();
    for (const x of items) (people.get(x.name) || people.set(x.name, []).get(x.name)).push(x);
    const rows = [...people].map(([name, list]) => ({ name, list, sum: list.reduce((s, x) => s + x.left, 0) })).sort((a, b) => b.sum - a.sum)
      .map((p) => `<li class="cash-hand__who"><span><b>${esc(tr(p.name))}</b></span><b>${esc(money(p.sum))}</b></li>${p.list.map((x) => {
        const said = saidOf(x, tr);
        const cur = (x.cur || []).map((c) => `${Math.round(c.amount * 100) / 100} ${c.currency}`).join(' + ');
        const part = x.left < x.thb ? ` · ${tr('из')} ${money(x.thb)}` : '';
        return `<li class="cash-hand__row"><span>${x.plate ? `<span class="plate">#${esc(String(x.plate).replace(/^#/, ''))}</span> ` : ''}${esc(x.model || (x.plate ? '' : tr('машина не указана')))}
          <span class="muted jr-small">${esc(tr(WHAT[x.kind] || 'оплата'))} ${esc(ddmm(x.day))}${esc(part)}${cur ? ` · ${esc(cur)}` : ''}${x.type === 'unknown' && x.author ? ` · ${tr('автор отчёта')} ${esc(x.author)}` : ''}</span>
          ${said ? `<span class="jr-small cash-hand__said${said.bad ? ' fin-less' : ''}">💬 ${esc(said.text)}</span>` : ''}</span><span class="cash-hand__sum">${esc(money(x.left))}</span></li>`;
      }).join('')}`).join('');
    return `<ul class="fin-bal__list cash-hand">${rows}</ul>
      <p class="muted jr-small">${tr('Наличные из отчётов, которых нет в записях бухгалтера. Внесёт — строка уйдёт сама. Не внесла к 16:00 следующего дня — бот спросит сотрудника в группе.')}${since ? ` ${tr('Считаем с {day}.', { day: ddmm(since) })}` : ''}</p>`;
  }

  window.CashHand = { render };
}());
