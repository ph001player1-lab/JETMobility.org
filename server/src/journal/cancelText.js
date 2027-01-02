/**
 * ============================================================================
 * «Бронь отменили» — как это узнать в сообщении рабочей группы (решение владельца 27.12)
 * ============================================================================
 * 27.12 отчёт «Booking cancelled» портал записал как новую бронь: вид отчёта смотрели по первому слову. Теперь отмену
 * ищет этот код — раньше всех остальных видов:
 *  - по-русски, по-английски и по-тайски: «Booking cancelled», «The client canceled the booking», «Отмена брони»;
 *  - с ошибками: «Boking canseled», «Book ing cancelled», «bookingcancelled», «от мена броны»;
 *  - в первой строке, в тексте и в примечании к другому отчёту («Note! Customer cancelled the booking for …»).
 * Отменой НЕ считается: условие («if customer cancel…», «если клиент отменит»), отрицание («not cancelled»), вопрос,
 * правила («free cancellation») и отмена не брони (доставка, страховка, рейс).
 * «Нужно отменить», «хочет отменить» — ещё не отмена: sure = false, портал спросит автора.
 * Код без базы и без ИИ.
 * ============================================================================
 */
import { nearest, unmix } from './words.js';

/* ------------------------------------------------------------ Слова */

const DONE_EN = ['canceled', 'cancelled', 'cancellation', 'cancelation', 'cancellations'];
const ACT_EN = ['cancel', 'cancels', 'canceling', 'cancelling'];
const NOT_EN = new Set(['cancer', 'chancel', 'channel', 'channels', 'counsel', 'concealed', 'candle', 'candles', 'candies', 'cancelable', 'counseled', 'channeled', 'cancers', 'handled']);
const DONE_RU = ['отмена', 'отмену', 'отмены', 'отменой', 'отмене', 'отменили', 'отменил', 'отменила', 'отменило', 'отменен', 'отменена', 'отменено', 'отменены', 'отменяет', 'отменяют', 'отменяем'];
const ACT_RU = ['отменить', 'отмените', 'отмени', 'отменяйте', 'отменяй', 'отменит', 'отменят'];
const NOT_RU = /^(отмет|отмеч|обмен|отмер|отмыв|отмах|обмён)/;
const BOOK_EN = ['booking', 'bookings', 'reservation', 'reservations'];
const BOOK_RU = ['бронь', 'брони', 'броню', 'бронью', 'броней', 'бронирование', 'бронирования', 'резерв'];

const low = (s) => unmix(s).toLowerCase().replace(/ё/g, 'е');
/** 'done' — отменили, 'act' — отменить / отмените; null — другое слово */
function cancelWord(w) {
  if (/^[a-z]+$/.test(w)) {
    if (w.length < 5 || NOT_EN.has(w)) return null;
    const v = w[0] === 'k' ? `c${w.slice(1)}` : w;
    if (nearest(v, DONE_EN, 0)) return 'done';
    if (nearest(v, ACT_EN, v.length > 5 ? 1 : 0) || (v.length === 5 && nearest(v, ['cancel'], 1))) return /ed$|ld$/.test(v) && v.length > 6 ? 'done' : 'act';
    return v.length >= 7 && nearest(v, DONE_EN, 2) ? 'done' : null;
  }
  if (/^[а-я]+$/.test(w)) {
    if (w.length < 5 || NOT_RU.test(w)) return null;
    const v = w[0] === 'а' ? `о${w.slice(1)}` : w;
    // «отменит» и «отменил» — разный смысл: точное слово главнее похожего
    if (nearest(v, ACT_RU, 0)) return 'act';
    if (nearest(v, DONE_RU, 1)) return 'done';
    return nearest(v, ACT_RU, 1) ? 'act' : null;
  }
  return /ยกเลิก/.test(w) ? 'done' : null;
}
const isBook = (w) => (/^[a-z]+$/.test(w) ? /^(book|booked|reserve|reserved)$/.test(w) || (w.length >= 5 && w[0] !== 'l' && Boolean(nearest(w, BOOK_EN, w.length >= 6 && w[0] === 'b' ? 2 : 1)))
  : /^[а-я]+$/.test(w) ? /^(брон|забронир)/.test(w) || (w.length >= 4 && w[0] === 'б' && Boolean(nearest(w, BOOK_RU, 1))) : /จอง/.test(w));

// Отменили не бронь: доставку, страховку, рейс
const OTHER = /^(deliver(y|ies)?|pick(up)?|extension|payments?|transfers?|insurance|orders?|tasks?|meetings?|appointments?|flights?|tickets?|trips?|tours?|hotels?|shifts?|services?|repairs?|requests?|messages?|calls?|contracts?|subscriptions?|cards?|visas?|доставк\p{L}*|забор\p{L}*|продлени\p{L}*|оплат\p{L}*|плат[её]ж\p{L}*|перевод\p{L}*|страхов\p{L}*|заказ\p{L}*|задач\p{L}*|встреч\p{L}*|рейс\p{L}*|пол[её]т\p{L}*|билет\p{L}*|смен[аыуе]|ремонт\p{L}*|сервис\p{L}*|заявк\p{L}*|звон\p{L}*|договор\p{L}*|экскурси\p{L}*)$/u;
const WHO = /^(clients?|customers?|guests?|renters?|he|she|they|we|клиент\p{L}*|гост\p{L}*|арендатор\p{L}*|он|она|они|мы|ลูกค้า)$/u;

// Условие или правило, а не факт
const IF = /(^|[^\p{L}])(if|unless|in case|incase|whether|если|в случае|ถ้า|หาก)(?![\p{L}])/u;
const MAYBE = /(^|[^\p{L}])(can|could|may|might|would|when|whenever|once|free|policy|rules?|terms?|conditions?|before|after|for|without|может\p{L}*|могут|можно|мог\p{L}*|когда|при|после|до|бесплатн\p{L}*|услови\p{L}*|правил\p{L}*|штраф\p{L}*|без)\s*$/u;
const WHEN = /(^|[^\p{L}])(when|whenever|once|когда)(?![\p{L}])/u;
const RULES_AFTER = /^\s*(fees?|policy|rules?|terms?|conditions?|charges?|insurance|is\s+free|бесплатн\p{L}*|услови\p{L}*|возможн\p{L}*|штраф\p{L}*)(?![\p{L}])/u;
const NOT = /(^|[^\p{L}])(not|never|no|isn['’]?t|wasn['’]?t|aren['’]?t|don['’]?t|didn['’]?t|doesn['’]?t|won['’]?t|can['’]?t|cannot|hasn['’]?t|haven['’]?t|не|нет|ни|никто|ไม่|อย่า)(\s+(yet|be|been|to|want|going|want\s+to|going\s+to|ещ[её]|был[аои]?|будет|будем|хочет|хотят|надо|нужно))*\s*$/u;
// Собираются отменить — ещё не отменили
const WANT = /(^|[^\p{L}])((need|needs|have|has|want|wants|wanted|wanna|going|plans?|planning|like|thinks?|thinking|about|ought|try|trying)\s+to|will|should|must|to\s+be|will\s+be|must\s+be|should\s+be|нужно|надо|нада|хоч\p{L}*|хот\p{L}*|собира\p{L}*|планиру\p{L}*|дума\p{L}*|будет|будем|должн\p{L}*|потребу\p{L}*)\s*$/u;

// Вернуть предоплату: «Return predeposit: 5.000 ₽», «refund the booking payment», «вернули предоплату», «возврат брони»
const BACK = /(^|[^\p{L}])(ret[urn]{2,4}\p{L}*|re+f+[uo]nd\p{L}*|give\s+back|gave\s+back|send\s+back|sent\s+back|pay\s*back|paid\s*back|верн\p{L}*|возвр\p{L}*|возвращ\p{L}*|отда(?:ть|ли|й\p{L}*))(?![\p{L}])(?!\s*:?\s*\d{1,2}[./]\d{1,2}(?!\d))|()(คืน)/iu;
const PREPAID = /(pre\s*-?\s*d[eiy]?p[oa]?[sz]+[iea]?t\p{L}*|pre\s*-?\s*pa(?:y|i)\p{L}*|advance(?:\s+payment)?|(?:b[ou]+k+ing|reservation)\s*(?:payment|deposit|money|fee|prepayment)|пр[еи]д\s*-?\s*[оа]пл[ао]т\p{L}*|пр[еи]д\s*-?\s*д[еи]п[оа]з[ие]т\p{L}*|аванс\p{L}*|задат\p{L}*|(?:деньг\p{L}*|оплат\p{L}*)\s+за\s+брон\p{L}*|เงินจอง|ค่าจอง|มัดจำ(?:การ)?จอง)/iu;
/**
 * Вернуть предоплату по брони (решение владельца 02.01.2027: ответ «Return predeposit: 5.000 ₽» на бронь — это отмена, а портал
 * держал технику дальше). Сама фраза — ещё не отмена: она ею становится только ответом на бронь, которую не выдали
 * (cancelReport.js). Возврат залога («Return deposit») — конец аренды, не отмена. { text } или null
 */
export function prepayBackIn(body) {
  for (const line of String(body || '').replace(/[\p{Extended_Pictographic}️*_~]/gu, ' ').split('\n')) {
    for (const c of clausesOf(line)) {
      const s = low(c);
      if (/\?\s*$/.test(s) || !PREPAID.test(c)) continue;
      const m = BACK.exec(c);
      if (!m || IF.test(s) || NOT.test(s.slice(0, m.index + (m[1] || '').length)) || /(^|[^\p{L}])(not|non|no|without|не|без|нет)\s*-?\s*(re|верн|возвр)/u.test(s)) continue;
      return { text: c.replace(/\s+/g, ' ').trim().slice(0, 300) };
    }
  }
  return null;
}

/* ------------------------------------------------------------ Разбор */

/** Предложения сообщения: точка внутри даты («22.12») предложение не делит */
const clausesOf = (text) => text.match(/[^\n.!?;…]+(?:\.(?=\S)[^\n.!?;…]*)*[.!?;…]*/g) || [];

/** Слова предложения с местом в нём; «can celled», «от мена» — одно слово, «bookingcancelled» — два */
function tokensOf(s) {
  const raw = [...s.matchAll(/[\p{L}\p{M}'’]+/gu)].map((m) => ({ w: m[0], at: m.index, end: m.index + m[0].length }));
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    const t = raw[i];
    const next = raw[i + 1];
    const near = next && /^[ \t]{1,2}$/.test(s.slice(t.end, next.at));
    // Слово разорвано пробелом: целиком оно — из словаря, по частям — нет
    if (near && !cancelWord(t.w) && !cancelWord(next.w) && !isBook(next.w) && [...DONE_EN, ...ACT_EN, ...DONE_RU, ...ACT_RU, ...BOOK_EN, ...BOOK_RU].includes(t.w + next.w)) {
      out.push({ w: t.w + next.w, at: t.at, end: next.end });
      i += 1;
      continue;
    }
    if (near && cancelWord(t.w) === 'act' && /^(l?led|ed|lation)$/.test(next.w)) { out.push({ w: 'cancelled', at: t.at, end: next.end }); i += 1; continue; }
    // Два слова без пробела
    const cut = t.w.length >= 11 && !cancelWord(t.w) && !isBook(t.w) ? [...t.w].findIndex((_, k) => k >= 4 && t.w.length - k >= 5
      && ((isBook(t.w.slice(0, k)) && cancelWord(t.w.slice(k))) || (cancelWord(t.w.slice(0, k)) && isBook(t.w.slice(k))))) : -1;
    if (cut > 0) { out.push({ w: t.w.slice(0, cut), at: t.at, end: t.at + cut }, { w: t.w.slice(cut), at: t.at + cut, end: t.end }); continue; }
    out.push(t);
  }
  return out;
}

const REFUSE = /(^|[^\p{L}])(refused|declined|rejected|отказал\p{L}*|отказыва\p{L}*)(?![\p{L}])/u;

/** Отмена в одном предложении: { sure } или null. first — это первая строка сообщения */
function inClause(clause, first) {
  const s = low(clause);
  if (/\?\s*$/.test(s)) return null;
  const toks = tokensOf(s);
  // «Клиент отказался от брони», «Customer refused the booking» — та же отмена
  const no = REFUSE.exec(s);
  if (no && !IF.test(s) && toks.some((t) => isBook(t.w)) && !NOT.test(s.slice(0, no.index + no[1].length))) return { sure: true };
  let best = null;
  toks.forEach((t, i) => {
    const how = cancelWord(t.w);
    if (!how || best?.sure) return;
    const before = s.slice(0, t.at);
    const after = s.slice(t.end);
    // Условие: «if customer cancel …», «cancel … if …» (после запятой — уже другая мысль)
    if (IF.test(before) || IF.test(after.split(',')[0])) return;
    // Ближняя часть предложения: «He is not coming, cancelled the booking» — отрицание относится к другому
    const near = before.split(/,|(?<![\p{L}])(?:and|so|then|because|but|и|но|поэтому|потому)(?![\p{L}])/u).at(-1);
    if (NOT.test(near) || MAYBE.test(near) || WHEN.test(near) || RULES_AFTER.test(after)) return;
    if (/(^|[^\p{L}])(can|could|may|might|would|может\p{L}*|могут|можно)(\s+[\p{L}]+){1,2}\s*$/u.test(near)) return;
    // Что отменили: сначала слова после, потом — до
    const right = toks.slice(i + 1, i + 5).find((x) => isBook(x.w) || OTHER.test(x.w));
    const left = toks.slice(Math.max(0, i - 5), i).filter((x) => isBook(x.w) || OTHER.test(x.w));
    const obj = right && isBook(right.w) ? 'book' : left.length ? (isBook(left[0].w) ? 'book' : 'other') : right ? 'other' : null;
    if (obj === 'other') return;
    const who = toks[i - 1] && (WHO.test(toks[i - 1].w) || (/^(has|have|had|just|also|сам|уже)$/.test(toks[i - 1].w) && toks[i - 2] && WHO.test(toks[i - 2].w)));
    // Не названо, что отменили: верим первой строке («Cancelled») и «клиент отменил»
    if (!obj && !who && !(first && toks.length <= 14 && i <= 2)) return;
    best = { sure: !WANT.test(near) };
  });
  return best;
}

/**
 * Отмена брони в сообщении: { sure, head, text } или null.
 * head — об этом первая строка (или первые две: «Booking» / «Cancelled»), text — само предложение
 */
export function cancelIn(body) {
  const lines = String(body || '').replace(/[\p{Extended_Pictographic}️*_~]/gu, ' ').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  // Слово «Cancelled» на второй строке под «Booking»
  if (lines[1] && /^[\p{L}\s]{3,24}$/u.test(lines[1]) && low(lines[0]).split(/\s+/).every((w) => isBook(w)) && cancelWord(low(lines[1]).trim())) lines.splice(0, 2, `${lines[0]} ${lines[1]}`);
  let hit = null;
  lines.forEach((line, n) => {
    // Обращение к человеку («@Alex, …») — не часть фразы
    const said = line.replace(/^(@~?[^\s,]+(?:\s+\p{Lu}\p{L}+){0,3}\s*,?\s*)+/u, '');
    for (const [k, c] of clausesOf(said).entries()) {
      const r = inClause(c, n === 0 && k === 0);
      if (!r || (hit && (hit.sure || !r.sure))) continue;
      hit = { sure: r.sure, head: n === 0, text: c.replace(/\s+/g, ' ').trim().slice(0, 300) };
    }
  });
  return hit;
}

// Машина названа не как отменённая: «customer rented Xmax #4596 instead», «moved to #284»
const TAKEN = /(rented|rents|took|takes|taken|wants?|chose|changed?\s+(it\s+)?to|moved?\s+to|switch\w*\s+to|now\s+(on|has)|взял\p{L}*|возьм\p{L}*|пересел\p{L}*|берет|хочет|выбрал\p{L}*)([^#\n]{0,40})#?\s?$/u;
/** Госномер в строке назван как машина, которую клиент взял вместо отменённой */
export const takenInstead = (before) => TAKEN.test(low(before)) && !/instead\s+of|вместо/.test(low(before).slice(-40));
