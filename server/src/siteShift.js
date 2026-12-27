/**
 * ============================================================================
 * «🔀 kokoncar.com → jetmobility.org»: когда можно отпустить старый сайт
 * ============================================================================
 * Решение владельца 27.12: сайта два, jetmobility.org растёт рекламой, kokoncar.com не трогаем. Перенаправить
 * его можно, когда он даёт не больше трети аренд несколько месяцев подряд. Считаем по арендам, а не по
 * посещениям: посещения с рекламы пропадают вместе с оплатой.
 *
 * Источник аренды: её заявка → переписка клиента с ботом (по телефону) → источник той же поездки →
 * «уже брал раньше». Номера нет ни в заявках, ни у бота — клиент пришёл мимо кнопок сайтов: к менеджеру
 * напрямую или в офис. Остальное — «неизвестно», и порог считаем с запасом: будто все неизвестные —
 * с kokoncar.com. Так нехватка данных не выдаст «уже можно».
 * ============================================================================
 */

import * as db from './db.js';
import { sourceRentals } from './crm.js';
import { sourceByCode, siteSourceCode, sourceOfChat } from './marketing.js';
import { sitePeople } from './siteStats.js';

const BANGKOK_MS = 7 * 3600_000;
export const OLD_SITE = 'kokoncar.com';
export const NEW_SITE = 'jetmobility.org';
/** Порог: доля старого сайта; сколько полных месяцев подряд нужно, чтобы готовиться и чтобы переключать */
export const LIMIT = 1 / 3;
export const READY_MONTHS = 3;
export const PREPARE_MONTHS = 2;
/** Метка на kokoncar.com стоит с 21.12.2026: первый месяц, который видно целиком, — январь */
export const FIRST_FULL_MONTH = '2027-01';
const FIRST_MONTH = '2026-12';

export const BUCKETS = ['old', 'new', 'ads', 'agent', 'word', 'repeat', 'direct', 'unknown'];

const q = {
  requests: db.raw.prepare('SELECT id, source_ref, site_host, heard_from FROM requests'),
  chats: db.raw.prepare('SELECT chat_key, phone FROM bot_chats')
};

const tail = (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length >= 8 ? d.slice(-9) : ''; };
const monthOf = (ts) => new Date(Date.parse(ts) + BANGKOK_MS).toISOString().slice(0, 7);
const hostOf = (v) => String(v || '').toLowerCase().replace(/^www\./, '');

/** Источник { sourceRef, heardFrom, siteHost } → группа таблицы; ничего нет — null */
function bucketOf(s) {
  if (!s) return null;
  const code = s.sourceRef || (s.siteHost ? siteSourceCode(s.siteHost) : null);
  const src = code ? sourceByCode(code) : null;
  if (src) {
    if (src.kind === 'site') return hostOf(src.host) === OLD_SITE ? 'old' : hostOf(src.host) === NEW_SITE ? 'new' : 'unknown';
    // Реклама, соцсети, карты
    if (['ads', 'social', 'maps'].includes(src.kind)) return 'ads';
    return src.kind === 'word' ? 'word' : 'agent';
  }
  const said = String(s.heardFrom || '').toLowerCase();
  if (!said) return null;
  if (said.startsWith('друзья')) return 'word';
  if (said.startsWith('уже брал')) return 'repeat';
  if (said.startsWith('отель или агент')) return 'agent';
  if (said.startsWith('google') || said.startsWith('реклама')) return 'ads';
  // «сайт» (какой — не сказал), «другое: из интернета» — это мог быть и kokoncar.com
  return 'unknown';
}

/** Итог месяца: ok — порог выдержан даже с запасом, over — старый сайт даёт больше трети, unsure — мешают неизвестные */
export function verdictOf({ total, old, unknown }) {
  if (!total) return 'empty';
  if (old / total > LIMIT) return 'over';
  return (old + unknown) / total <= LIMIT ? 'ok' : 'unsure';
}

/** Сводка по месяцам (свежий первым): аренды по источникам, люди на сайтах, итог */
export async function siteShift(now = Date.now()) {
  const requests = new Map(q.requests.all().map((r) => [r.id, r]));
  const chats = new Map();
  for (const c of q.chats.all()) for (const t of [tail(c.phone), tail(c.chat_key)]) if (t && !chats.has(t)) chats.set(t, c.chat_key);
  const rentals = await sourceRentals(now);
  // Источник у поездки один: клиент пришёл с сайта, через три дня сменил байк — это тот же клиент сайта
  const trips = new Map();
  const own = (r) => {
    const req = r.requestId ? requests.get(r.requestId) : null;
    const byRequest = req ? bucketOf({ sourceRef: req.source_ref, heardFrom: req.heard_from, siteHost: req.site_host }) : null;
    if (byRequest && byRequest !== 'unknown') return byRequest;
    if (r.agent) return 'agent';
    const chat = r.phones.map((p) => chats.get(tail(p))).find(Boolean) || null;
    const byChat = chat ? bucketOf(sourceOfChat(chat)) : null;
    if (byChat && byChat !== 'unknown') return byChat;
    if (r.repeat) return 'repeat';
    if (req || chat || byRequest || byChat || !r.phones.some(tail)) return 'unknown';
    return 'direct';
  };
  const rank = (b) => (b === 'unknown' ? 0 : b === 'direct' ? 1 : b === 'repeat' ? 2 : 3);
  for (const r of rentals) {
    const b = own(r);
    const cur = trips.get(r.trip);
    if (!cur || rank(b) > rank(cur)) trips.set(r.trip, b);
  }
  const today = monthOf(new Date(now).toISOString());
  const months = new Map();
  for (const r of rentals) {
    const month = monthOf(r.startTs);
    if (month < FIRST_MONTH || month > today) continue;
    if (!months.has(month)) months.set(month, { month, total: 0, rent: 0, by: Object.fromEntries(BUCKETS.map((b) => [b, 0])), unknown: [] });
    const m = months.get(month);
    const b = trips.get(r.trip);
    m.total++;
    m.rent += r.rent;
    m.by[b]++;
    if (b === 'unknown') m.unknown.push({ plate: r.plates[0] || '', model: r.model || '', from: r.from, requestId: r.requestId });
  }
  const list = [...months.values()].sort((a, b) => b.month.localeCompare(a.month)).slice(0, 12).map((m) => {
    const [y, mo] = m.month.split('-').map(Number);
    const last = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
    const people = sitePeople(`${m.month}-01`, last).byHost;
    return {
      ...m, unknown: m.unknown.sort((a, b) => b.from.localeCompare(a.from)).slice(0, 100),
      people: { old: people.get(OLD_SITE) || 0, new: people.get(NEW_SITE) || 0 },
      share: m.total ? Math.round((m.by.old / m.total) * 100) : 0,
      shareMax: m.total ? Math.round(((m.by.old + m.by.unknown) / m.total) * 100) : 0,
      // Текущий месяц и месяцы до метки на kokoncar.com в счёт порога не идут
      full: m.month < today && m.month >= FIRST_FULL_MONTH,
      verdict: verdictOf({ total: m.total, old: m.by.old, unknown: m.by.unknown })
    };
  });
  // Сколько последних полных месяцев подряд порог выдержан
  let streak = 0;
  for (const m of list.filter((x) => x.full)) { if (m.verdict !== 'ok') break; streak++; }
  return {
    old: OLD_SITE, new: NEW_SITE, limit: Math.round(LIMIT * 100), since: FIRST_FULL_MONTH, months: list, streak,
    need: READY_MONTHS, state: streak >= READY_MONTHS ? 'ready' : streak >= PREPARE_MONTHS ? 'prepare' : 'wait'
  };
}
