/**
 * Проверка перед вопросом в рабочую группу (решение владельца 27.12). ИИ просит «уточнить» и то, что уже написано, а
 * подпись варианта, которую забыли перевести на человеческий язык, уходила людям кодом: «r other from 08.09».
 *
 *  - alreadyAnswered — ответ уже есть: в самом сообщении, в отчёте, на который оно отвечает (в том числе через альбом), или
 *    в портале. Такой вопрос не задаём. Сомнение («15 000 или 5 000?», «верно ли…») — не нехватка данных, его пропускаем;
 *  - unclearText — в тексте вопроса код вместо слов, пустой или одинаковые варианты. Такой текст людям не отправляем.
 */
import { DAY_MS } from './util.js';
import { plateKey } from './fleet.js';
import { listVehicles } from './fleetStore.js';
import { canonKey } from './plateAlias.js';
import { recordOf } from './reportRecord.js';
import { quotedMessage } from './quotedReport.js';
import { statusHistories, contactOf } from './vehicleStatus.js';
import { contactIn } from './journal/parse.js';
import { platesIn, saysCorrection } from './correctionText.js';

const parse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };

/* ------------------------------------------------------------ Ответ уже есть */

// О чём спрашивают. «fixed» — «что именно исправили?»
const TOPICS = {
  plate: /\bplates?\b|\bwhich\s+(?:\w+\s+){0,3}(?:vehicle|car|bike|scooter|motorbike|motorcycle)\b|гос\s?номер|номер\s+(?:машин|байк|скутер|мотоцикл)|как(?:ая|ой|ую)\s+(?:машин|байк|скутер|мотоцикл)/iu,
  to: /\breturn\s+dates?\b|\bend\s+dates?\b|\buntil\s+(?:when|what)\b|\bhow\s+many\s+days\b|\bhow\s+long\b|дат[аыу]\s+возврат|до\s+како(?:го|е)|на\s+сколько/iu,
  dates: /\bdates?\b|\bfrom\s+when\b|\bperiod\b|(?<!\p{L})дат[аыу]?(?!\p{L})|период|с\s+какого/iu,
  contact: /\bcontacts?\b|\bphone\b|\bclient'?s?\s+(?:number|name)\b|\bwho\s+is\s+the\s+(?:client|customer|renter)\b|\bwhich\s+(?:client|customer)\b|контакт|телефон|как(?:ой|ого)\s+клиент|кто\s+клиент/iu,
  deposit: /\bdeposits?\b|залог|депозит/iu,
  delivery: /\bdelivery\s+(?:fee|price|cost|sum|amount)\b|\bdelivery\b.*\bhow\s+much\b|\bhow\s+much\b.*\bdelivery\b|(?:цена|сумма|стоимость)\s+доставки/iu,
  rent: /\brent(?:al)?\s+(?:price|sum|amount|cost|fee|total)\b|\bprice\b|\bhow\s+much\b.*\brent|(?:сумма|цена|стоимость)\s+аренды/iu,
  km: /\bmileage\b|\bodometer\b|пробег|одометр/iu,
  fuel: /\bfuel\b|топлив|бензин/iu
};
const FIXED = /\bwhat\b.*\b(?:correct|fix|chang|wrong|updat|mean)|\bwhich\s+(?:report|part|field|detail|value|data|one|message)\b.*\b(?:correct|fix|chang|wrong)|(?<!\p{L})что\s+(?:\p{L}+\s+){0,3}(?:исправ|поправ|измен|неверн|не\s*так|ошиб)/iu;
// Просят проверить или выбрать, а не дописать: такой вопрос — по делу, даже если значение есть
const DOUBT = /\bor\b|\bbut\b|\binstead\b|\bwhereas\b|\bdiffer|\bmismatch|\bmatch(?:es)?\b|\badd\s+up\b|\bbefore\b|\btwice\b|\bboth\b|\bconfirm|\breally\b|\btoo\s+(?:low|high|long|short|big|small)\b|\b(?:right|correct)\s+(?:dates?|price|sum|amount|deposit|mileage|contact|one)\b|^\s*(?:is|are|was|were|did|does|do|should|has|have)\b|(?<!\p{L})(?:или|но|вместо|расход|не\s*сход|не\s*совпад|раньше|точно|верно\s+ли|правильно\s+ли|подтверд)/iu;

const isNote = (row) => row.kind === 'note' || row.kind === 'question';
/** Машина в портале на момент сообщения: идущая аренда (не та, что открыло само сообщение) */
function rentOf(plate, row) {
  const at = Date.parse(row.ts);
  const h = statusHistories().get(canonKey(plate));
  const own = (r) => r.src === 'group' && String(r.ref || '').split('|')[0] === row.id;
  return [...(h?.rent ? [h.rent] : []), ...(h?.rents || [])].find((r) => !own(r) && r.start <= at && (!r.end || r.end >= at - DAY_MS / 2)) || null;
}

/**
 * Ответ на вопрос о сообщении уже есть: { topics, where: 'message' | 'report' | 'portal' }. null — нет, спрашивать можно.
 * Отвечено должно быть на всё, о чём спрашивают
 */
export function alreadyAnswered(row, question) {
  const ask = String(question || '').replace(/\s+/g, ' ').trim();
  if (!row?.id || !ask) return null;
  const known = new Set(listVehicles().map((v) => plateKey(v.plate)));
  const quoted = quotedMessage(row.quoted_id);
  const report = quoted && quoted.id !== row.id && !String(quoted.text || '').includes('[portal ') ? quoted : null;
  // «Что исправить?» — поправка называет номер, и он уже стоит в отчёте
  if (FIXED.test(ask)) {
    if (!report || !saysCorrection(row.text)) return null;
    const rec = recordOf(report);
    const has = [...rec.main, rec.from, rec.to].filter(Boolean).map(canonKey);
    const { said, was } = platesIn(row.text, (p) => known.has(canonKey(p)));
    const right = said.filter((p) => !was.has(p));
    return right.length && right.every((p) => has.includes(canonKey(p))) ? { topics: ['fixed'], where: 'report' } : null;
  }
  if (DOUBT.test(ask)) return null;
  let topics = Object.keys(TOPICS).filter((k) => TOPICS[k].test(ask));
  if (topics.includes('to')) topics = topics.filter((k) => k !== 'dates');
  if (!topics.length) return null;

  const knows = (msg, k) => {
    const rec = recordOf(msg);
    const f = parse(msg.data, {}).fields || {};
    const plates = [...rec.main, rec.from, rec.to].filter(Boolean);
    if (k === 'plate') return plates.length > 0 && plates.every((p) => known.has(canonKey(p)));
    if (k === 'dates') return Boolean(rec.dFrom && rec.dTo && rec.dFrom <= rec.dTo);
    if (k === 'to') return Boolean(rec.dTo && (!rec.dFrom || rec.dFrom <= rec.dTo));
    if (k === 'contact') return Boolean(contactOf(f.contact)?.phone || contactOf(f.contact)?.name || contactIn(msg.text));
    return rec[k] !== null && rec[k] !== undefined && rec[k] !== '';
  };
  // Портал знает, у кого машина и до какого числа: для новой брони и выдачи это прежний клиент — не ответ
  const single = [...new Set([...recordOf(row).main, ...(report ? recordOf(report).main : [])].map(canonKey))];
  const rent = ['booking', 'issue', 'changed'].includes(row.kind) || single.length !== 1 ? null : rentOf(single[0], row);
  let where = 'message';
  for (const k of topics) {
    if (knows(row, k)) continue;
    if (report && isNote(row) && knows(report, k)) { where = where === 'portal' ? where : 'report'; continue; }
    if (k === 'contact' && rent && (contactOf(rent.client || rent.contact)?.phone || rent.client?.name)) { where = 'portal'; continue; }
    return null;
  }
  return { topics, where };
}

/* ------------------------------------------------------------ Понятен ли текст */

// Коды вместо слов: undefined, r_other, wsUntil, {name}; имена @nick_name, почта и ссылки — не коды
const CODE = [/\b(?:undefined|null|NaN)\b/, /\[object \w+\]/, /Invalid Date/, /\{\w+\}/, /(?<![\w@./-])[a-z]+(?:_[a-z0-9]+)+(?![\w@./-])/, /(?<![\w@./-])[a-z]{2,}[A-Z][a-z]+(?![\w@./-])/];
// Код с пробелом вместо «_»: «r other», «b keep»
const BARE_CODE = /^(?!a\s)[a-z]\s+[a-z]+/;

/** Что в тексте вопроса непонятно людям — словами, null — всё понятно */
export function unclearText(text) {
  const body = String(text || '').replace(/\[portal[^\]]*\]/g, '').replace(/https?:\/\/\S+/g, '').trim();
  if (!body) return 'пустой текст';
  for (const re of CODE) { const m = re.exec(body); if (m) return `код вместо слов: «${m[0]}»`; }
  const options = body.split('\n').map((l) => /^\s*(\d{1,2})\.\s*(.*)$/.exec(l)).filter(Boolean).map((m) => m[2].trim());
  for (const [i, o] of options.entries()) {
    if (!/[\p{L}\p{N}]/u.test(o)) return `пустой вариант ${i + 1}`;
    if (BARE_CODE.test(o)) return `код вместо слов: «${o}»`;
    if (options.indexOf(o) !== i) return `одинаковые варианты: «${o}»`;
  }
  return null;
}
