/**
 * ============================================================================
 * Слова отчётов с ошибками (решение владельца 27.12: «человеческий фактор»)
 * ============================================================================
 * В группу пишут с телефона и на бегу: «Boking», «Book ing», «bookingcancelled», «Rnted», «Вooking» с русской «В»,
 * «*Rented*» жирным. Здесь — сравнение слов и починка первой строки, чтобы отчёт не потерялся из-за опечатки.
 * Код без базы и без ИИ. Настоящие слова («looking», «rental») опечаткой не считаем.
 * ============================================================================
 */

/** Сколько букв отличается: замена, лишняя, пропущенная, две соседние местами (для коротких слов хватает) */
export function typos(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j += 1) d[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) for (let j = 1; j <= b.length; j += 1) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

/** Слово w — это одно из targets с опечаткой (не больше max букв, первая буква та же) → нужное слово или null */
export function nearest(w, targets, max = 1) {
  if (targets.includes(w)) return w;
  let best = null;
  let left = max + 1;
  for (const t of targets) {
    if (t[0] !== w[0] || Math.abs(t.length - w.length) > max) continue;
    const n = typos(w, t);
    if (n < left) { best = t; left = n; }
  }
  return best;
}

// Русские буквы, похожие на латинские: «Вооking», «Rеntеd». Чиним только слово, где буквы вперемешку
const TWINS = { а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x', і: 'i',
  А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', У: 'Y', Х: 'X', І: 'I' };
export const unmix = (text) => String(text || '').replace(/[a-zа-яёі]+/giu, (w) => (/[a-z]/i.test(w) && /[а-яёі]/i.test(w) && [...w].every((c) => /[a-z]/i.test(c) || TWINS[c])
  ? [...w].map((c) => TWINS[c] || c).join('') : w));

// Слова шаблона, в которых ошибаются: «Boking», «Depositv», «Recieved», «Extention», «Delivary»
const TEMPLATE_WORDS = ['booking', 'rented', 'accepted', 'extension', 'changed', 'payment', 'deposit', 'delivery', 'received', 'returned', 'mileage', 'contact', 'location', 'amount'];
// Похожие настоящие слова — не опечатка
const REAL_WORDS = new Set(['booked', 'bookings', 'rental', 'rent', 'renter', 'accept', 'accepts', 'extend', 'extended', 'extensions', 'change', 'changes', 'changing', 'payments', 'deposits',
  'deposited', 'deliver', 'delivered', 'receive', 'receives', 'receiver', 'return', 'returns', 'contacts', 'contract', 'contacted', 'locations', 'amounts', 'charged', 'looking', 'cooking', 'accepter',
  'boxing', 'backing', 'boating', 'charges', 'relented', 'retained', 'cancelled', 'canceled']);

/** Слово шаблона с одной опечаткой → как надо; остальные слова — как есть */
export const fixWords = (s) => s.replace(/[a-z]{5,}/g, (w) => (REAL_WORDS.has(w) || TEMPLATE_WORDS.includes(w) ? w : nearest(w, TEMPLATE_WORDS) || w));

// Короткие подписи полей («Renr:», «Fule:», «Form:»): только когда подпись — одно слово
const SHORT_LABELS = ['rent', 'fuel', 'from', 'total', 'price', 'helmet'];
const REAL_LABELS = new Set(['rest', 'rend', 'full', 'farm', 'firm', 'frog', 'prize', 'pride', 'tonal', 'rents', 'fuels', 'totals', 'prices', 'helmets', 'priced']);
export const fixLabel = (label) => (/^[a-z]{3,7}$/.test(label) && !REAL_LABELS.has(label) ? nearest(label, SHORT_LABELS) || label : label);

/* ------------------------------------------------------------ Первая строка отчёта */

// С чего начинается отчёт. «rent» — и «Rent», и «Rented»
const HEADS = ['booking', 'rented', 'accepted', 'extension', 'changed', 'payment', 'service'];
const HEAD_REAL = new Set([...REAL_WORDS, 'services', 'serviced', 'expected', 'excepted', 'pavement']);
const headWord = (w) => {
  if (w.length < 5 || HEAD_REAL.has(w)) return null;
  return nearest(w, HEADS, w.length >= 8 ? 2 : 1);
};
// Слова первой строки без пробелов: «topickup», «tochange»
const JOINED = [['to pick up', 'topickup'], ['to change', 'tochange']];

/**
 * Первая строка строчными буквами → так, как её читают правила: опечатка в первом слове, слово с пробелом внутри
 * («Book ing», «Ren ted»), слова без пробелов («Topickup», «Bookingdelivery»), «To pik up», «Reservation» — это бронь
 */
export function fixHead(line) {
  const said = line.replace(/^[^\p{L}\d#@+]+/u, '');
  const [first = '', second = '', third = ''] = said.match(/[a-z]+/g) || [];
  if (!first || !said.startsWith(first)) return said;
  if (/^(reservation|reserved|reserve)$/.test(first) || (first.length > 8 && nearest(first, ['reservation'], 2))) return said.replace(first, 'booking');
  const ok = nearest(first, HEADS, 0) || HEAD_REAL.has(first);
  const word = ok ? null : headWord(first);
  if (word) return said.replace(first, word);
  // «To pik up», «To pickup», «Topick up», «To chang the bike»
  const head = said.match(/^[a-z]+(?:\s+[a-z]+){0,2}/)[0];
  const parts = head.split(/\s+/);
  for (const [right, joined] of JOINED) {
    for (let n = 1; n <= parts.length; n += 1) {
      const piece = parts.slice(0, n).join('');
      if (piece[0] === 't' && piece[1] === 'o' && Math.abs(piece.length - joined.length) <= 1 && typos(piece, joined) <= 1) {
        const at = new RegExp(`^${parts.slice(0, n).join('\\s+')}`);
        return said.replace(at, right);
      }
    }
  }
  if (ok) return said;
  // Пробел внутри слова: «Book ing», «Accep ted», «Exten sion»
  if (second && !HEADS.includes(second)) {
    const two = nearest(first + second, HEADS, 0) || (third && nearest(first + second + third, HEADS, 0));
    if (two) return said.replace(new RegExp(`^${first}\\s+${second}${two.length > (first + second).length ? `\\s+${third}` : ''}`), two);
  }
  // Пропущен пробел: «Bookingdelivery», «Rentedto»
  const glued = HEADS.find((h) => first.startsWith(h) && first.length > h.length + 1);
  return glued && !HEAD_REAL.has(first) ? said.replace(first, `${glued} ${first.slice(glued.length)}`) : said;
}

// «Rental start 12.10.26», «From 22.12.26», «Rent 12,000 thb»: двоеточие забыли
const NO_COLON_DATE = /^(from|fron|to|date|return|rental start(?:ed)?|rental ends?|start|end|start date|end date|return date)\s*[-–—=.]?\s*(?=\d{1,2}\s?[./]\s?\d{1,2})/i;
// Сумма — только если кроме неё в строке почти ничего нет: «Deposit 500 usd already received, passport returned» и
// «Deposit 400 usdt used for Xadv #3954» — фраза о деньгах, а не поле отчёта
const SUM = '[~≈=]?\\s*[$€£฿₽]?\\s*\\d[\\d\\s.,]*\\s*(?:thb|baht|usdt|usd|rub|gbp|euros?|eur|aud|[$€£฿₽])?';
const NO_COLON_SUM = new RegExp(`^(rent|price|deposit|delivery|total|received|returned|left amount|to return|to receive|booking received|rent \\+ delivery|pick ?up)\\s*[-–—=]?\\s*(?=${SUM}(?:\\s*[/+=]\\s*${SUM}){0,3}\\s*[.,]?\\s*(?:\\/\\s*month)?\\s*(?:\\(?(?:in )?(?:cash|transfer|paid|bank transfer)\\)?)?\\s*[.,!]?$)(?=.*(?:thb|baht|usd|rub|gbp|eur|aud|[$€£฿₽]))`, 'i');
// «Mileage 15822 km», «Fuel 95%»
const NO_COLON_CAR = /^(mileage|fuel)\s*[-–—=]?\s*(?=\d[\d.,\s]*(?:km|%|\(\d|$))/i;
/** Подпись без двоеточия → с двоеточием, чтобы поле прочиталось */
export const addColon = (line) => line.replace(NO_COLON_DATE, '$1: ').replace(NO_COLON_SUM, '$1: ').replace(NO_COLON_CAR, '$1: ');
