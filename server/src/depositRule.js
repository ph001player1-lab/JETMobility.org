/**
 * 🔒 Залог рублёвым переводом не принимаем (решение владельца 01.01.2027). Наличными — в любой валюте, в том числе
 * в рублях; переводом — в другой валюте или USDT. Аренду, доставку и предоплату рублями переводить можно.
 * 31.12 бот написал клиенту, что залог можно перевести рублями: так было в правилах. Теперь правило проверяет код:
 * ответ бота, который обещает такой залог, клиенту не уйдёт. Узнаём по словам, с опечатками, на четырёх языках.
 * Чистые функции, без базы: их проверяет библиотека диалогов (dialogLibrary.js) перед каждой выкаткой.
 */

/** Что ответить вместо неверного */
export const DEPOSIT_RULE = {
  ru: 'Залог принимаем наличными в любой валюте, в том числе в рублях, в USDT или переводом в другой валюте. Рублёвым переводом залог не принимаем.',
  en: 'We take the deposit in cash in any currency, including roubles, in USDT, or by transfer in another currency. We do not accept the deposit as a rouble bank transfer.',
  th: 'เงินมัดจำรับเป็นเงินสดได้ทุกสกุลรวมถึงรูเบิล หรือเป็น USDT หรือโอนเป็นสกุลเงินอื่น แต่ไม่รับเงินมัดจำที่โอนเป็นรูเบิลค่ะ',
  zh: '押金可用任何货币的现金支付（包括卢布），也可用USDT或其他货币转账。我们不接受卢布转账支付押金。'
};

/* ------------------------------------------------ Слова */

const KINDS = [
  ['D', /^(?:зал[оа][гк]\p{L}*|з[оа]лог\p{L}*|д[еи]поз\p{L}*|d[ei]p[oa][sz]\p{L}*|security)$/u],
  // По этим словам ясно и «рубли», и «перевод»
  ['X', /^(?:сбер\p{L}*|сбп|тиньк?о?ф*\p{L}*|т-банк\p{L}*|альфа-?банк\p{L}*|sber\p{L}*|sbp|tinkof\p{L}*)$/u],
  ['B', /^(?:руб|рубл\p{L}*|рубел\p{L}*|рупл\p{L}*|росси[йи]ск\p{L}*|rub|rubs|ro?u?bles?|ro?u?bels?|russian|₽)$/u],
  ['T', /^(?:п[еи]р[еи]в[оеё]д\p{L}*|п[еи]р[еи]в[еи]с[тт]\p{L}*|перевож\p{L}*|перечисл\p{L}*|безнал\p{L}*|tran?s?fe?r+\p{L}*|trasfer\p{L}*|wire\p{L}*|remit\p{L}*)$/u],
  ['C', /^(?:нал|налом|налич\p{L}*|н[ао]лич\p{L}*|кэш\p{L}*|cash)$/u],
  ['U', /^(?:бат|бат[аыоу]\p{L}*|доллар\p{L}*|евро|юсдт|тайск\p{L}*|друг\p{L}*|ин(?:ой|ая|ую|ых)|usdt?|eur|euros?|thb|baht|bath|dollars?|thai|another|other|different|promptpay|qr|tether|฿|\$|€)$/u],
  ['A', /^(?:люб\p{L}*|any|all|всех)$/u],
  ['R', /^(?:аренд\p{L}*|прокат\p{L}*|доставк\p{L}*|предоплат\p{L}*|брон\p{L}*|страховк\p{L}*|rent\p{L}*|deliver\p{L}*|pre-?pay\p{L}*|booking|reservation|insurance|down)$/u],
  ['P', /^(?:оплат\p{L}*|оплач\p{L}*|плат\p{L}*|остат\p{L}*|сумм\p{L}*|pay|pays|paid|paying|payments?|balance|remaining|amount|total)$/u],
  ['N', /^(?:не|нет|нельзя|н[еи]возможн\p{L}*|недоступ\p{L}*|кроме|no|not|never|cannot|unable|unavailable|except|\p{L}+n['’]?t)$/u],
  ['J', /^(?:и|или|либо|and|or|&|\+|\/|plus)$/u],
  ['K', /^(?:но|а|однако|зато|but|while|whereas|however)$/u],
  ['S', /^(?:в|во|на|с|по|к|для|за|как|так|же|то|том|числе|тоже|также|включая|валют\p{L}*|банковск\p{L}*|банк\p{L}*|карт\p{L}*|сч[её]т\p{L}*|in|by|via|with|the|an?|of|as|to|also|both|either|including|currenc\p{L}*|bank|card|account|form)$/u]
];
const kindOf = (w) => (/^[,]$/.test(w) ? ',' : /^[—–:;()-]$/.test(w) ? '-' : KINDS.find(([, re]) => re.test(w))?.[0] || 'O');
// «К сожалению» и «а также» — не отдельная мысль
const SOFT = /,?\s*(?<!\p{L})(?:к сожалению|увы|unfortunately|sorry|а также|as well as)(?!\p{L}),?/giu;
// «$», «₽» и «฿» стоят у чисел: «300 $»; числа в разборе не участвуют
const tokens = (s) => (String(s).toLowerCase().replace(/ё/g, 'е').replace(SOFT, (m) => (/также|well/i.test(m) ? ' , ' : ' '))
  .match(/\p{L}[\p{L}\p{M}'’]*(?:-\p{L}[\p{L}\p{M}]*)?|[₽฿$€&+/,—–:;()]|(?<=\s)-(?=\s)/gu) || []).map((w) => ({ w, k: kindOf(w) }));

const sentences = (text) => String(text || '').replace(/<[^>]+>/g, ' ').match(/[^.!?。！？\n]+(?:\.(?=[a-zа-я\d])[^.!?。！？\n]+)*[.!?。！？]*/giu)?.map((s) => s.trim()).filter(Boolean) || [];

/* ------------------------------------------------ «Перевод рублями» в предложении */

/** Где в предложении сказано «перевод в рублях»: [[начало, конец], …] */
function pairs(t) {
  const out = [];
  const isRub = (i) => t[i].k === 'B' || (t[i].k === 'A' && /^(?:валют|currenc)/.test(t[i + 1]?.w || ''));
  for (let i = 0; i < t.length; i += 1) {
    if (t[i].k === 'X') { out.push([i, i]); continue; }
    if (t[i].k === 'T') {
      // «переводом в батах, долларах или рублях», «перевести залог нам рублями», «переводом или наличными в рублях»
      let other = 0, currency = false, joined = true;
      for (let j = i + 1; j < t.length; j += 1) {
        const { k } = t[j];
        if (isRub(j)) { out.push([i, j]); break; }
        if (k === 'C' && !(joined && !currency)) break;
        if (k === 'O') { other += 1; if (other > 3) break; }
        if (k === 'U') currency = true;
        if (k === 'T' || k === 'N' || k === 'K' || (k === '-' && !currency)) break;
        if (!['J', ',', 'C'].includes(k)) joined = false;
      }
    }
    if (isRub(i)) {
      // «рублями переводом», «в рублях или USDT — наличными или переводом»; «рубли или перевод в USDT» — не о рублях
      let other = 0;
      for (let j = i + 1; j < t.length; j += 1) {
        const { k } = t[j];
        if (k === 'T') {
          let n = j + 1;
          while (t[n] && ['S', 'O'].includes(t[n].k) && n < j + 4) n += 1;
          if (t[n]?.k !== 'U') out.push([i, j]);
          break;
        }
        if (k === 'O') { other += 1; if (other > 2) break; }
        if (k === 'N' || k === 'K' || k === 'R') break;
      }
    }
  }
  return out;
}

const SUBJECT = ['D', 'R', 'P'];
/** «Аренду, доставку и залог»: о чём речь в этом месте — залог в перечне или нет */
function groupAt(t, i) {
  let a = i, b = i, joined = false;
  const go = (n) => t[n] && ([...SUBJECT, 'J', ',', 'S'].includes(t[n].k));
  while (go(a - 1)) { a -= 1; if (t[a].k === 'J') joined = true; }
  while (go(b + 1)) { b += 1; if (t[b].k === 'J') joined = true; }
  if (t[i].k === 'D') return 'D';
  return joined && t.slice(a, b + 1).some((x) => x.k === 'D') ? 'D' : t[i].k;
}

/** О чём «перевод рублями»: 'D' — залог, 'R' — аренда, доставка, предоплата, 'P' — просто оплата, null — не сказано */
function subjectOf(t, [from, to]) {
  // «Залог можно оплатить переводом»: «оплатить» — не предмет, если назван залог или аренда
  const find = (list, kinds = ['D', 'R']) => { const i = list.find((n) => kinds.includes(t[n]?.k)); return i === undefined ? null : groupAt(t, i); };
  const range = (a, b, step) => { const r = []; for (let i = a; step > 0 ? i <= b : i >= b; i += step) r.push(i); return r; };
  const inside = find(range(from, to, 1));
  if (inside) return inside;
  let l = from - 1; while (l >= 0 && ![',', 'K'].includes(t[l].k)) l -= 1;
  let r = to + 1; while (r < t.length && ![',', 'K'].includes(t[r].k)) r += 1;
  const near = [range(from - 1, l + 1, -1), range(to + 1, r - 1, 1), range(from - 1, 0, -1), range(to + 1, t.length - 1, 1)];
  return near.reduce((got, list) => got || find(list), null) || near.reduce((got, list) => got || find(list, ['P']), null);
}

// Вернуть прежний залог рублями можно: правило — о приёме
const BACK = /^(?:верн\p{L}*|возвра\p{L}*|refund\p{L}*|return\p{L}*|back)$/u;
function isRefund(t, [from, to]) {
  let l = from; while (l > 0 && ![',', '-', 'K'].includes(t[l - 1].k)) l -= 1;
  let r = to; while (r < t.length - 1 && ![',', '-', 'K'].includes(t[r + 1].k)) r += 1;
  return t.slice(l, r + 1).some((x) => BACK.test(x.w));
}

/** «Не принимаем», «нельзя», «кроме рублей» — рядом с «переводом рублями», в той же части предложения */
function denied(t, [from, to]) {
  if (t.slice(from, to + 1).some((x) => x.k === 'N')) return true;
  const list = (i) => ['U', 'B', 'A'].includes(t[i - 1]?.k) || ['U', 'B', 'A'].includes(t[i + 1]?.k);
  for (let i = from - 1; i >= 0 && t[i].k !== '-' && t[i].k !== 'K' && !(t[i].k === ',' && !list(i)); i -= 1) if (t[i].k === 'N') return true;
  let crossed = 0;
  for (let i = to + 1; i < t.length && t[i].k !== 'K'; i += 1) {
    if (t[i].k === 'N') return true;
    if (['-', ','].includes(t[i].k) && !list(i)) crossed = i;
    // После тире или запятой «нельзя» стоит сразу: «переводом в рублях — нельзя»
    if (crossed && i - crossed >= 3) break;
  }
  return false;
}

// Тайский и китайский пишут без пробелов: слова ищем в строке
const ASIAN = { D: /มัดจำ|เงินประกัน|押金|保证金/u, B: /รูเบิล|卢布|₽/u, T: /โอน|转账|汇款|转帐/u, N: /ไม่|ห้าม|ยกเว้น|不|无法|别|除了/u, C: /เงินสด|现金/u };
// «转账 в другой валюте» и «โอน USDT» — не о рублях
const OTHER_MONEY = /(?:其他|其它|别的)(?:货币|币种)的?(?:转账|汇款)|USDT\s*(?:转账|汇款)|โอน(?:เป็น)?\s*(?:สกุลเงินอื่น|USDT|บาท)/giu;
const asian = (s) => /[\u0e01-\u0e3a\u0e40-\u0e4e\u4e00-\u9fff]/u.test(s);

/** «Перевод рублями» в каждом предложении: [{ sentence, subject, denied }]. about — о чём говорили до этого текста */
function rubTransfers(text, about = null) {
  const out = [];
  let topic = about;
  for (const sentence of sentences(text)) {
    if (asian(sentence)) {
      const plain = sentence.replace(OTHER_MONEY, ' ');
      const has = (k) => ASIAN[k].test(plain);
      if (has('B') && has('T')) out.push({ sentence, subject: has('D') ? 'D' : topic, denied: has('N') });
      if (has('D')) topic = 'D';
      continue;
    }
    const t = tokens(sentence);
    for (const p of pairs(t)) if (!isRefund(t, p)) out.push({ sentence, subject: subjectOf(t, p) || topic, denied: denied(t, p) });
    const at = t.findLastIndex((x) => SUBJECT.includes(x.k));
    if (at >= 0) topic = groupAt(t, at);
  }
  return out;
}
/** О чём шла речь в конце текста: 'D' — о залоге */
function topicOf(text) {
  let topic = null;
  for (const s of sentences(text)) {
    if (asian(s)) { if (ASIAN.D.test(s)) topic = 'D'; continue; }
    const t = tokens(s), at = t.findLastIndex((x) => SUBJECT.includes(x.k));
    if (at >= 0) topic = groupAt(t, at);
  }
  return topic;
}

/* ------------------------------------------------ Клиент спросил, бот ответил */

/** Клиент спрашивает про залог рублёвым переводом. before — что он прочёл перед этим: «Залог 10 000» → «Можно на Сбер?» */
export const asksRubDeposit = (text, before = '') => String(text || '').length <= 1500 && rubTransfers(text, topicOf(before)).some((x) => x.subject === 'D');

const YES = /(?<!\p{L})(?:да|ага|конечно|можно|можете|сможете|хорошо|без проблем|подойд[её]т|подходит|принимаем|yes|yep|sure|of course|no problem|certainly|works?|fine|you can|we (?:do )?accept|okay|ok)(?!\p{L})|ได้ค่ะ|ได้เลย|ได้ครับ|可以|没问题/iu;

// «No problem», «не вопрос» — это согласие, а не отказ
const FINE = /(?<!\p{L})(?:no (?:problem|worries)|не вопрос|нет проблем|не проблема)\p{L}*/giu;

/**
 * Обещает ли ответ бота залог рублёвым переводом: [{ why: 'said' | 'agreed', sentence }]. Пусто — всё верно.
 * client — последние слова клиента, before — сообщение бота перед ними: простое «да, можно» — тоже обещание
 */
export function depositFlaws(text, { client = '', before = '' } = {}) {
  const found = rubTransfers(text);
  const said = [...new Set(found.filter((x) => x.subject === 'D' && !x.denied).map((x) => x.sentence))].map((sentence) => ({ why: 'said', sentence }));
  if (said.length || !client || !asksRubDeposit(client, before)) return said;
  // Отказ, «наличными» или «рублями — аренду и предоплату» — это ответ; «да, можно» — обещание
  if (found.some((x) => x.denied || x.subject === 'R')) return [];
  for (const sentence of sentences(text)) {
    const t = asian(sentence) ? null : tokens(sentence.replace(FINE, ' '));
    const other = t ? t.some((x) => ['N', 'C'].includes(x.k)) : ASIAN.N.test(sentence) || ASIAN.C.test(sentence);
    if (other) return [];
  }
  const yes = sentences(text).find((s) => YES.test(s));
  return yes ? [{ why: 'agreed', sentence: yes }] : [];
}
