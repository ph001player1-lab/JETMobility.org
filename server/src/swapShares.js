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
 *
 * О пересадке могут и не написать: клиент просто вернул машину, которую ему не выдавали. Такую пересадку находит
 * quietSwaps() (решение владельца 31.12: за чужие дни инвестору не начисляем).
 * ============================================================================
 */

const DAY_MS = 86400000;
const days = (from, to) => (from && to && to >= from ? Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1 : 0);
const near = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/**
 * Строки пересадок машины key: [{ day, thb, from, to, days, all, sum, other, id, chain, paid }] — other: ключ второй машины,
 * chain — одна оплата и все её пересадки (туда и обратно), paid — дни этой оплаты.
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
          const row = { day: day > e.day ? day : e.day, from: day > e.from ? day : e.from, to: e.to, days: left, all, sum: e.thb, id: `swap:${card.id}:${k}:${e.id || e.day}`,
            chain: `${card.id}:${from}:${e.id || e.day}`, paid: { from: e.from, to: e.to } };
          if (thb && at === key) out.push({ ...row, thb: -thb, other: seg[k].key });
          if (thb && seg[k].key === key) out.push({ ...row, thb, other: at });
          at = seg[k].key;
        }
      }
    }
  }
  return out.sort((a, b) => a.day.localeCompare(b.day));
}

/**
 * Пересадка туда и обратно — только парой (решение владельца 01.01.2027). Клиент пересел в сверенные дни, а сверка об этом не знала:
 * вся оплата там осталась у прежней машины. Вернулся уже после сверки — и его дни прибавились бы к ней второй раз.
 * inside(x) — строка в сверенных днях; known(x) — сверка эту пересадку учла. → { rows: что считать, extra: что отбросили }
 */
export function pairedMoves(moves, inside, known, from = '') {
  const lost = new Set();
  const rows = [];
  const extra = [];
  for (const x of moves) {
    if (inside(x)) { if (!known(x)) lost.add(x.chain); continue; }
    if (lost.has(x.chain)) extra.push(x);
    if (!lost.has(x.chain) || x.day < from) rows.push(x);
  }
  return { rows, extra };
}

/** Номера отличаются одной цифрой — в отчёте опечатка, а не другая машина */
const typo = (a, b) => a.length === b.length && [...a].filter((c, i) => c !== b[i]).length === 1;

/**
 * Пересадки без отчёта: клиент вернул машину key, а выдавали ему other, и её он не возвращал.
 * cards: [{ id, phone, segments }], returns: [{ id, key, phone, day }] → [{ card, key, other, day, back, ref }].
 * day — когда key освободил прежний клиент: раньше её отдать не могли. Стояла свободной — день неизвестен (null).
 */
export function quietSwaps(cards, returns) {
  const mineOf = new Map();
  for (const c of cards) if (c.phone) mineOf.set(c.phone, [...(mineOf.get(c.phone) || []), c]);
  const out = new Map();
  for (const r of returns) {
    const mine = mineOf.get(r.phone);
    // Машину, которая числится у клиента, вернули как обычно; повтор отчёта о возврате — тоже не пересадка
    if (!mine || mine.some((c) => c.segments.some((s) => s.key === r.key && near(s.to, 7) >= r.day))) continue;
    const own = mine.filter((c) => c.segments.at(-1).from <= r.day && c.segments.at(-1).to >= near(r.day, -1));
    if (own.length !== 1) continue;
    const last = own[0].segments.at(-1);
    if (last.key === r.key || typo(last.key, r.key) || returns.some((x) => x.key === last.key && x.phone === r.phone && x.day >= last.from)) continue;
    const before = cards.flatMap((c) => c.segments.filter((s) => s.key === r.key && s.from <= r.day)).map((s) => s.to).sort().at(-1) || '';
    // Машина в этот день числится за другим клиентом: это его возврат, а телефон в отчёте — общий
    if (before >= r.day) continue;
    out.set(own[0].id, { card: own[0].id, key: r.key, other: last.key, day: before > last.from ? before : null, back: r.day, ref: r.id });
  }
  return [...out.values()];
}

/** Аренды с пересадками без отчёта: последний отрезок делится на «до» и «после» */
export function withQuiet(cards, list) {
  const by = new Map(list.filter((x) => x.day).map((x) => [x.card, x]));
  return by.size ? cards.map((c) => {
    const x = by.get(c.id);
    if (!x) return c;
    const last = c.segments.at(-1);
    return { ...c, segments: [...c.segments.slice(0, -1), { ...last, to: near(x.day, -1) }, { key: x.key, from: x.day, to: x.back }] };
  }) : cards;
}

/** Эту оплату точнее объясняет другая аренда той же машины: она началась ближе к первому дню оплаты */
function taken(cards, card, key, e) {
  const gap = (c) => Math.min(...c.segments.filter((s) => s.key === key && e.from >= near(s.from, -1) && e.from <= s.to).map((s) => Math.abs(Date.parse(s.from) - Date.parse(e.from))));
  const mine = gap(card);
  return cards.some((c) => c !== card && gap(c) < mine);
}
