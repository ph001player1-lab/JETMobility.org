/**
 * Какие диалоги могли стать заявкой (решение владельца 25.12). Доля «диалог → заявка» считается без двух групп:
 *   had   — заявка у этого клиента уже была: он отвечает на напоминание бота или менеджеру по ней. Сюда же —
 *           партнёры и коллеги, чья заявка не клиентская (sender b2b, staff);
 *   empty — только нажал «Старт» или выбрал язык и ничего не спросил.
 * Один счёт для «Завода», ежедневного отчёта, целей Маркетолога, «Ботов» и вкладки «Диалоги».
 */

import * as db from './db.js';
import { LANGUAGES } from './i18n.js';
import { digits } from './util.js';
import { chatForRequest } from './botChats.js';

// Клиент, который вернулся через два месяца и ничего не оставил, — это уже новый диалог без заявки
export const HAD_DAYS = 60;
const DAY_MS = 86400000;

const q = {
  requests: db.raw.prepare(`SELECT id, channel, client_chat_id, client_phone FROM requests
    WHERE created_at >= ? AND created_at < ? AND channel != 'test' ORDER BY id`),
  texts: db.raw.prepare("SELECT text FROM bot_messages WHERE chat_key = ? AND who = 'client' AND at >= ? AND at < ?")
};

/** Ключ диалога заявки: по чату клиента или по телефону; null — не определить */
export function chatKeyOf(r) {
  try {
    return chatForRequest(r)?.chat_key || (digits(r.client_phone) ? `wa:${digits(r.client_phone)}` : null);
  } catch {
    return null;
  }
}

const LANG_TITLES = new Set(Object.values(LANGUAGES).map((l) => l.title));

/** «Старт», ссылка источника или выбор языка. Бронь с сайта («/start bk_…») и фото без подписи — не пустой запуск */
export function isEmptyText(text) {
  const s = String(text || '').trim().replace(/^🔘\s*/u, '');
  return /^\/(start(\s+ref_[\w-]+)?|lang\w*)$/i.test(s) || LANG_TITLES.has(s);
}

/**
 * Диалоги периода, которые в долю не входят.
 * @param dialogs [{ chat_key }] — диалоги периода
 * @param got Set ключей, у которых за период есть клиентская заявка: они в счёт всегда
 * @param win { from, to } — период, мс
 * → Map(chat_key → { kind: 'had' | 'empty', ids: номера прежних заявок })
 */
export function outOfCount(dialogs, got, { from, to }) {
  const out = new Map();
  const rest = new Set(dialogs.map((d) => d.chat_key).filter((k) => !got.has(k)));
  if (!rest.size) return out;
  const [since, a, b] = [from - HAD_DAYS * DAY_MS, from, to].map((ms) => new Date(ms).toISOString());
  for (const r of q.requests.all(since, b)) {
    const key = chatKeyOf(r);
    if (!rest.has(key)) continue;
    if (!out.has(key)) out.set(key, { kind: 'had', ids: [] });
    out.get(key).ids.push(r.id);
  }
  for (const key of rest) {
    if (!out.has(key) && q.texts.all(key, a, b).every((m) => isEmptyText(m.text))) out.set(key, { kind: 'empty', ids: [] });
  }
  return out;
}
