/**
 * ============================================================================
 * Инспектор ⑤ — ИИ читает заметку в отчёте о возврате техники
 * ============================================================================
 * Сотрудник пишет в рабочую группу отчёт о возврате («Accepted / #3652 … / Note! …»). Если в нём
 * есть свободный текст про состояние техники, ИИ решает: есть ли повреждение или неисправность,
 * которую механику стоит проверить или починить, и пишет короткую строку механику на трёх языках.
 * Телефоны и ники из текста убираем заранее; деньги и имена в ответ не попадают.
 * ============================================================================
 */

import { askStructured } from './claude.js';

const SYSTEM = `You help the mechanic of a scooter, motorcycle and car rental company in Phuket.
You get one vehicle return report that a staff member posted in the company's work group (usually in English).
Decide whether the report mentions DAMAGE or a DEFECT of the vehicle that the mechanic should check or fix:
scratches, dents, a broken or bad mirror, lights, tyres, brakes, a chain, a crack, a missing or broken part, a fall or an accident.
NOT damage: fuel level and fuel charges, cleaning, late return, delivery or pick-up fees, deposit and money, helmets returned,
the customer's plans, wishes to install new equipment, availability of the vehicle.
A part that "was already in bad condition" IS still something to check.
If the request lists KNOWN missing or broken parts that the company has already ordered, a mention of those parts is NOT new damage
(the vehicle was rented out without them) — answer damage=false unless the report mentions something else.
If there is damage, write one short line for the mechanic (at most 90 characters) in Russian (ru), English (en) and Thai (th):
what to check or fix and where, e.g. "Проверить правое зеркало — в плохом состоянии".
Never include names, phone numbers, money amounts or contract numbers. If there is no damage, return damage=false and empty lines.`;

const SCHEMA = {
  type: 'object',
  properties: {
    damage: { type: 'boolean' },
    ru: { type: 'string' },
    en: { type: 'string' },
    th: { type: 'string' }
  },
  required: ['damage', 'ru', 'en', 'th'],
  additionalProperties: false
};

/** Без телефонов, ников и строки контакта клиента */
export function maskNote(text) {
  return String(text || '')
    .split('\n')
    .filter((line) => !/^\s*(contact|tel|phone|whats ?app|telegram)\b/i.test(line))
    .join('\n')
    .replace(/\+?\d[\d\s().-]{7,}\d/g, '[phone]')
    .replace(/@[\w.]{3,}/g, '@[nick]')
    .slice(0, 1500);
}

/** { result: { damage, ru, en, th }, model, usd }. known — детали, уже заказанные («🛒 Заказ запчастей») */
export async function readReturnNote({ text, model, known = [] }) {
  const list = (Array.isArray(known) ? known : []).map((x) => String(x).slice(0, 120)).filter(Boolean).slice(0, 20);
  const knownText = list.length ? `\n\nKNOWN missing or broken parts, already ordered (not new damage): ${list.join('; ')}` : '';
  return askStructured({
    system: SYSTEM, schema: SCHEMA, purpose: 'inspector_note', staff: null, model, effort: 'low',
    content: [{ type: 'text', text: `Return report: """${maskNote(text)}"""${knownText}` }]
  });
}
