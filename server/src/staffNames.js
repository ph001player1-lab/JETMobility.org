/**
 * Как называть сотрудника людям: имя из «Доступов»; если там только номер телефона —
 * имя, которым он подписан в рабочей группе WhatsApp (игра, выбор сотрудника в «＋ Операция»).
 */
import * as db from './db.js';
import { digits } from './util.js';
import { lidPhones } from './journal/journal.js';

const waNameQ = db.raw.prepare("SELECT author_name FROM wa_messages WHERE author = ? AND author_name IS NOT NULL AND author_name != '' ORDER BY ts DESC LIMIT 1");
export const phonesOf = (value) => String(value || '').split(/[,;\s]+/).map(digits).filter((x) => x.length >= 8);
const hasLetters = (v) => /\p{L}/u.test(v || '');

/** s — сотрудник из «Доступов»; lids — карта WhatsApp-идентификаторов на номера (lidPhones()) */
export function staffDisplayName(s, lids = lidPhones()) {
  if (hasLetters(s.name)) return s.name;
  // номер — в поле WhatsApp или прямо вместо имени («+66 81 …»)
  const fromName = digits(s.name);
  for (const phone of new Set([...phonesOf(s.whatsapp), ...(fromName.length >= 8 ? [fromName] : [])])) {
    const keys = [phone, ...Object.entries(lids).filter(([, p]) => digits(p) === phone).map(([lid]) => lid)];
    for (const key of keys) {
      const name = waNameQ.get(key)?.author_name;
      if (hasLetters(name)) return name;
    }
  }
  return s.name || s.email || `#${s.id}`;
}
