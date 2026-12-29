/**
 * ============================================================================
 * Клиент пересел на другую машину — аренда делится между ними по дням
 * ============================================================================
 * Деньги за аренду записаны на той машине, с которой её начали (или на которой продлили). Клиент пересел — оставшиеся
 * дни этой оплаты заработала другая машина (решение владельца 29.12). Кто на чём ездил, знает карточка аренды
 * (deals.js): её отрезки по порядку. День пересадки — уже новой машины; пересадка в последний день ничего не меняет.
 * Каждая пересадка — отдельная пара строк (минус у прежней, плюс у новой) в день пересадки, поэтому обратная пересадка
 * возвращает дни сама, а сверенные месяцы (investorLedger.js) не пересчитываются.
 *
 * «Комбо» — аренда, где дни машин известны заранее, — уже поделена в отчёте: у каждой части свои даты.
 * ============================================================================
 */

const DAY_MS = 86400000;
const days = (from, to) => (from && to && to >= from ? Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1 : 0);
const near = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/**
 * Строки пересадок машины key: [{ day, thb, from, to, days, all, sum, other, id }] — other: ключ второй машины.
 * cards: [{ id, segments: [{ key, from, to }] }] — аренды, где есть эта машина; eventsOf(key) — её деньги (vehicleEvents)
 */
export function swapMoves(key, cards, eventsOf) {
  const out = [];
  for (const card of cards) {
    const seg = card.segments;
    if (seg.length < 2 || !seg.some((s) => s.key === key)) continue;
    // У оплаты своя аренда: на этой машине в те же дни могла начаться уже следующая
    for (const from of new Set(seg.map((s) => s.key))) {
      for (const e of eventsOf(from).income) {
        if (e.type !== 'rent' || !(e.thb > 0) || !e.from || !e.to) continue;
        const own = seg.findIndex((s) => s.key === from && e.from >= near(s.from, -1) && e.from <= s.to);
        if (own < 0 || taken(cards, card, from, e)) continue;
        const all = days(e.from, e.to);
        // Где сейчас лежат деньги за остаток срока: сначала — на машине, на которую записали
        let at = from;
        for (let k = own + 1; k < seg.length; k += 1) {
          const day = seg[k].from;
          if (day >= e.to || seg[k].key === at) continue;
          const left = days(day > e.from ? day : e.from, e.to);
          const thb = Math.round((e.thb * left) / all);
          const row = { day: day > e.day ? day : e.day, from: day > e.from ? day : e.from, to: e.to, days: left, all, sum: e.thb, id: `swap:${card.id}:${k}:${e.id || e.day}` };
          if (thb && at === key) out.push({ ...row, thb: -thb, other: seg[k].key });
          if (thb && seg[k].key === key) out.push({ ...row, thb, other: at });
          at = seg[k].key;
        }
      }
    }
  }
  return out.sort((a, b) => a.day.localeCompare(b.day));
}

/** Эту оплату точнее объясняет другая аренда той же машины: она началась ближе к первому дню оплаты */
function taken(cards, card, key, e) {
  const gap = (c) => Math.min(...c.segments.filter((s) => s.key === key && e.from >= near(s.from, -1) && e.from <= s.to).map((s) => Math.abs(Date.parse(s.from) - Date.parse(e.from))));
  const mine = gap(card);
  return cards.some((c) => c !== card && gap(c) < mine);
}
