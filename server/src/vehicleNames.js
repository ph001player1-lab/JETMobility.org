/**
 * ============================================================================
 * Названия техники так, как их пишут люди (решение владельца 26.12)
 * ============================================================================
 * «MG HS Supersport Turbo», «Tracer900», «HD Sposter», «серая адвшка», «джолион», «Х-МАХ 300» — это модели парка.
 * Модуль ничего не знает о базе: ему дают текст и список моделей парка («Honda ADV 350»), он отвечает, какие из
 * них названы. Как сравнивает:
 *  - марку и лишние слова (комплектация, «new», «cc») не считает; главное — слово модели («adv», «jolion»);
 *  - русское написание переводит в латиницу: сначала по списку прозвищ, потом по буквам;
 *  - русские буквы, похожие на латинские («АDV», «ХМАХ»), читает как латинские;
 *  - слитно и раздельно — одно и то же («X ADV», «jo lion», «mgzs»);
 *  - перепутанные буквы прощает: одна в слове от 5 букв, две — от 8;
 *  - число не должно противоречить: ADV 160 — не ADV 350, CB500X — не CB500F. Другое число прощает, только если
 *    такая модель в парке одна («Tracer900» — это Tracer 9 GT).
 * Здесь же цвета по-русски и по-английски: «grey», «gray», «серая», «серенькую».
 * ============================================================================
 */

/* ------------------------------------------------------------ Цвета */

const COLOURS = [
  ['black', /^(black|blk|ч[её]рн\p{L}*)$/u],
  ['white', /^(white|wht|бел(ый|ая|ое|ого|ой|ую|ым|енький|енькая|енькую|еньк\p{L}*))$/u],
  ['grey', /^(gr[ea]y|graphite|сер(ый|ая|ое|ого|ой|ую|ым|еньк\p{L}*)|графит\p{L}*)$/u],
  ['silver', /^(silver|серебр\p{L}*)$/u],
  ['red', /^(red|красн\p{L}*|бордов\p{L}*)$/u],
  ['blue', /^(blue|navy|син(ий|яя|ее|его|ей|юю|им|еньк\p{L}*)|голуб\p{L}*)$/u],
  ['green', /^(green|khaki|зел[её]н\p{L}*|хаки)$/u],
  ['yellow', /^(yellow|ж[её]лт\p{L}*)$/u],
  ['orange', /^(orange|оранж\p{L}*)$/u],
  ['brown', /^(brown|bronze|коричн\p{L}*|бронз\p{L}*)$/u],
  ['gold', /^(gold|golden|золот\p{L}*)$/u],
  ['beige', /^(beige|cream|беж\p{L}*|кремов\p{L}*)$/u],
  ['purple', /^(purple|violet|фиолетов\p{L}*)$/u],
  ['pink', /^(pink|розов\p{L}*)$/u]
];
export const COLOUR_LIST = COLOURS.map(([c]) => c);
const COLOUR_NAMES = {
  ru: { black: 'чёрный', white: 'белый', grey: 'серый', silver: 'серебристый', red: 'красный', blue: 'синий', green: 'зелёный', yellow: 'жёлтый', orange: 'оранжевый',
    brown: 'коричневый', beige: 'бежевый', gold: 'золотой', purple: 'фиолетовый', pink: 'розовый' },
  th: { black: 'สีดำ', white: 'สีขาว', grey: 'สีเทา', silver: 'สีเงิน', red: 'สีแดง', blue: 'สีน้ำเงิน', green: 'สีเขียว', yellow: 'สีเหลือง', orange: 'สีส้ม',
    brown: 'สีน้ำตาล', beige: 'สีเบจ', gold: 'สีทอง', purple: 'สีม่วง', pink: 'สีชมพู' }
};
/** Цвет словом на языке портала */
export const colourName = (c, lang = 'en') => COLOUR_NAMES[lang]?.[c] || c || '';
// Один и тот же цвет люди называют по-разному: серая и серебристая, золотая и бежевая
const NEAR_COLOURS = [['grey', 'silver'], ['gold', 'beige'], ['gold', 'brown'], ['orange', 'brown'], ['white', 'beige']];

const colourOfWord = (w) => COLOURS.find(([, re]) => re.test(w))?.[0] || null;
/** Цвета, названные в тексте: «ADV 350 (black)» → ['black'] */
export function coloursIn(text) {
  const out = new Set();
  for (const w of String(text || '').toLowerCase().match(/\p{L}+/gu) || []) { const c = colourOfWord(w); if (c) out.add(c); }
  return [...out];
}
/** Подходит ли цвет: 2 — тот самый, 1 — похожий (серый и серебристый), 0 — другой */
export function colourFits(said, own) {
  if (said.some((c) => own.includes(c))) return 2;
  return said.some((a) => own.some((b) => NEAR_COLOURS.some((p) => p.includes(a) && p.includes(b)))) ? 1 : 0;
}

/* ------------------------------------------------------------ Слова */

const BRANDS = {
  honda: ['honda', 'хонда', 'хонду', 'хонды', 'хонде'], yamaha: ['yamaha', 'ямаха', 'ямаху', 'ямахи', 'ямахе'],
  kawasaki: ['kawasaki', 'кавасаки', 'кава'], ducati: ['ducati', 'дукати', 'дукатти'], harley: ['harley', 'davidson', 'hd', 'харлей', 'харлея', 'харли', 'дэвидсон', 'девидсон'],
  triumph: ['triumph', 'triumf', 'триумф'], suzuki: ['suzuki', 'сузуки'], royal: ['royal', 'enfield', 'enfild', 'роял', 'энфилд', 'энфильд'],
  lambretta: ['lambretta', 'lambreta', 'ламбретта', 'ламбретту', 'ламбретты', 'ламбрета', 'ламбрету'], haval: ['haval', 'хавал', 'хавейл', 'хавэйл', 'хавейла'],
  toyota: ['toyota', 'тойота', 'тойоту', 'тойоты', 'таёта', 'тоёта'], ford: ['ford', 'форд', 'форда'], byd: ['byd', 'бид', 'бивайди'],
  deepal: ['deepal', 'dipal', 'depal', 'дипал', 'депал', 'дипэл', 'дипала'], hyundai: ['hyundai', 'hundai', 'hyunday', 'хендай', 'хёндай', 'хундай', 'хюндай'],
  mg: ['mg', 'мг', 'эмджи'], nissan: ['nissan', 'ниссан'], chevrolet: ['chevrolet', 'chevy', 'шевроле'], cyclone: ['cyclone', 'cyclon', 'циклон', 'сайклон'],
  cfmoto: ['cfmoto'], mitsubishi: ['mitsubishi', 'митсубиси', 'мицубиси'], mazda: ['mazda', 'мазда'], bmw: ['bmw', 'бмв'], vespa: ['vespa', 'веспа'], ktm: ['ktm', 'ктм']
};
const BRAND_OF = new Map(Object.entries(BRANDS).flatMap(([b, list]) => list.map((w) => [w, b])));
/** Марка по слову: «форд», «Ford» → 'ford'; не марка — null */
export const brandOf = (w) => BRAND_OF.get(String(w || '').toLowerCase()) || null;

// Не различают модели: комплектация, вид, объём
const TRIMS = new Set(['new', 'cc', 'bike', 'scooter', 'car', 'moto', 'motorbike', 'motorcycle', 'pcs', 'unit', 'units', 'the', 'and', 'all', 'grand', 'pro', 'max',
  'turbo', 'sport', 'supersport', 'super', 'plus', 'gt', 'ultra', 'titanium', 'expedition', 'top', 'equipment', 'edition', 'hybrid', 'hev', 'ev', 'suv', 'auto', 'automatic',
  'wd', 'abs', 'robot', 'air', 'force', 'гранд', 'макси', 'турбо', 'спорт', 'новый', 'новая', 'кубов', 'куб', 'сс', 'байк', 'скутер', 'мото', 'мотоцикл', 'машина', 'авто', 'робот']);

// После марки — уже не модель: «Haval for the client», «Haval забрать»
const LINK_WORDS = new Set(['for', 'from', 'to', 'at', 'in', 'on', 'is', 'was', 'and', 'or', 'with', 'please', 'pls', 'back', 'на', 'для', 'из', 'от', 'до', 'в', 'и', 'с', 'у', 'забрать', 'клиенту', 'сегодня', 'завтра']);

// Прозвища: как модель называют в чатах. Слово слева — как в названии модели парка
const NICKS = [
  ['xadv', /^(иксадв|хадв|икс?эйдиви|xadw)\p{L}*$/u], ['adv', /^(адв|эйдиви|адиви|адэвэ)(шк\p{L}*|эшк\p{L}*|х\p{L}{1,2}|ш\p{L}*|\p{L})?$/u],
  ['forza', /^форз\p{L}*$/u], ['nmax', /^(н|эн)м[аэ]кс\p{L}*$/u], ['xmax', /^(х|икс|экс|хэ)м[аэ]кс\p{L}*$/u], ['click', /^клик\p{L}*$/u],
  ['pcx', /^(пцх|пцикс|писиикс|псх|рсх)\p{L}*$/u], ['filano', /^фил[ао]н\p{L}*$/u], ['jolion', /^д?ж[оё]л(и|е|ь|й)?[оёая]н\p{L}*$/u],
  ['everest', /^эверест\p{L}*$/u], ['ranger', /^р[еэ]й?н(д?ж)[еэ]р\p{L}*$/u], ['ecosport', /^экоспорт\p{L}*$/u], ['veloz', /^велоз?[зсц]\p{L}*$/u],
  ['city', /^сити$/u], ['captiva', /^каптив\p{L}*$/u], ['cruze', /^круз\p{L}{0,2}$/u], ['staria', /^стари[яюи]$/u], ['altis', /^альтис\p{L}*$/u], ['corolla', /^корол+[ау]?$/u],
  ['chr', /^(схр|чр|сихр|сиэйчар)$/u], ['crv', /^(срв|црв|сирви|сиарви)$/u], ['zs', /^(зс|зэс|зетэс|зс\p{L})$/u], ['hs', /^(хс|эйчэс)$/u],
  ['sylphy', /^с[иы]л[ьф]+ф?и$/u], ['atto', /^ат+о$/u], ['rebel', /^р[еэ]б[еэ]л\p{L}*$/u], ['monster', /^монст[еэ]?р\p{L}*$/u], ['hypermotard', /^(г|х)и?ай?пермот\p{L}*$/u],
  ['xdiavel', /^(икс|х)?д[иь]?яв[оеэ]л\p{L}*$|^(икс|х)?диав[еэ]л\p{L}*$/u], ['sportster', /^спорт?ст[еэ]р\p{L}*$/u], ['breakout', /^бр[еэ]й?каут\p{L}*$/u], ['meteor', /^метеор\p{L}*$/u],
  ['vulcan', /^вулкан\p{L}*$/u], ['versys', /^верс[иуы]с\p{L}*$/u], ['trident', /^тр(ай|и)дент\p{L}*$/u], ['bobber', /^боб+[еэ]р\p{L}*$/u],
  ['tracer', /^(тр[еэа]й?с+[еэ]р\p{L}*|treiser|treicer)$/u], ['niken', /^н[иа]й?кен\p{L}*$/u], ['boulevard', /^бульвар\p{L}*$/u], ['xsr', /^(хсе?р|иксср|иксэсар)\p{L}*$/u],
  ['cbr', /^(сбр|цбр|сибиар)\p{L}*$/u], ['cb', /^(сб|цб)$/u], ['scoopy', /^скупи$/u], ['aerox', /^аэрокс\p{L}*$/u]
];

// Русские буквы, похожие на латинские, и звучание остальных
const LOOK = { а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x', і: 'i' };
const SOUND = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'j', з: 'z', и: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u',
  ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'i', ь: '', э: 'e', ю: 'u', я: 'ia' };
const CYR = /[а-яіё]/u;
const LAT = /[a-z]/;
const sound = (w) => [...w].map((c) => SOUND[c] ?? c).join('');
const look = (w) => ([...w].every((c) => LOOK[c] || LAT.test(c)) ? [...w].map((c) => LOOK[c] || c).join('') : null);

/** Все прочтения слова: само, прозвище, по похожим буквам, по звучанию */
function readings(w) {
  const out = new Set();
  const nick = NICKS.find(([, re]) => re.test(w));
  if (nick) out.add(nick[0]);
  if (!CYR.test(w)) out.add(w);
  else {
    const l = look(w);
    if (l) { out.add(l); const n = NICKS.find(([, re]) => re.test(l)); if (n) out.add(n[0]); }
    if (!LAT.test(w)) out.add(sound(w));
  }
  return [...out];
}

/** Опечатки: замены, вставки, пропуски и перестановка соседних букв (Дамерау — Левенштейн) */
export function typoDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j += 1) d[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}
const likeWord = (a, b) => {
  const n = Math.max(a.length, b.length);
  return Math.min(a.length, b.length) >= 4 && typoDistance(a, b) <= (n >= 8 ? 2 : 1);
};

/** Текст → части по порядку: слова и числа. Количество («x2 …», «2 x …»), объём «cc» и год не считаем */
function partsOf(text) {
  const s = String(text || '').toLowerCase().normalize('NFKC').replace(/ё/g, 'е')
    .replace(/^\s*(?:[x×*]\s*\d{1,2}|\d{1,2}\s*[x×*])\s+/u, ' ').replace(/#\s?\d+/g, ' ').replace(/\br\.\s?e\.?(?=[\s,)]|$)/g, ' royal ').replace(/\bh[.\-/]d\b/g, ' hd ');
  const out = [];
  let gap = true;
  for (const m of s.matchAll(/\p{L}+|\p{N}+|[^\p{L}\p{N}]+/gu)) {
    const w = m[0];
    if (/^\p{N}+$/u.test(w)) { if (!/^20[1-3]\d$/.test(w)) out.push({ n: Number(w), raw: w, gap }); gap = false; }
    else if (/^\p{L}+$/u.test(w)) { if (colourOfWord(w)) { gap = true; continue; } out.push({ w, gap }); gap = false; }
    else gap = true;
  }
  return out;
}

/* ------------------------------------------------------------ Модели парка */

const cache = new Map();
/**
 * Название модели парка → { brand, heads: главные слова, trims, num, tail: буквы после числа, code: «s07», «v200» }.
 * also — как машины этой модели названы в карточках («RANGER 4WD MAX»): оттуда берём только комплектацию;
 * brand — марка из карточки: и та, которой нет в BRANDS, — не название модели
 */
function modelOf({ name, also = [], brand: card = '' }) {
  const id = [name, card, ...also].join('|');
  const hit = cache.get(id);
  if (hit) return hit;
  const parts = partsOf(name);
  const mark = partsOf(card).filter((p) => p.w).map((p) => p.w).filter((w) => !BRAND_OF.has(w));
  const brand = parts.map((p) => p.w && BRAND_OF.get(p.w)).find(Boolean) || (parts.some((p) => mark.includes(p.w)) ? mark[0] : null);
  const heads = new Set();
  const trims = new Set(also.flatMap((x) => partsOf(x).filter((p) => p.w && TRIMS.has(p.w)).map((p) => p.w)));
  let num = null;
  let tail = '';
  let code = null;
  const rest = parts.filter((p) => !(p.w && (BRAND_OF.has(p.w) || mark.includes(p.w))));
  for (let i = 0; i < rest.length; i += 1) {
    const p = rest[i];
    const next = rest[i + 1];
    if (p.n !== undefined) { if (num === null || p.n > num) num = p.n; continue; }
    if (p.w.length === 1) {
      if (next?.w && next.w.length <= 4 && !TRIMS.has(next.w)) { heads.add(p.w + next.w); i += 1; continue; }  // X-ADV, C-HR
      if (next?.n !== undefined && !next.gap) { code = `${p.w}${Number(next.raw)}`; continue; }                  // S07, V200
      if (rest[i - 1]?.n !== undefined && !p.gap) tail = p.w;                                                     // CB150R
      continue;
    }
    if (TRIMS.has(p.w)) { trims.add(p.w); continue; }
    if (next?.w?.length === 1 && p.w.length <= 3) { heads.add(p.w + next.w); i += 1; continue; }                 // CR-V
    heads.add(p.w);
  }
  const m = { name, brand, mark, heads: [...heads], trims: [...trims], num, tail, code };
  cache.set(id, m);
  return m;
}

/**
 * Какие модели парка названы в тексте: { models: ['Honda ADV 350'], how, number }. names — названия моделей или
 * { name, also } (also — названия из карточек). how: 'exact' — слово как в названии (или прозвище), 'typo' — с
 * опечаткой, 'brand' — названа только марка (моделей может быть несколько); number: 'ok' — число сошлось, 'none' —
 * числа нет, 'off' — число другое, но модель с таким словом одна. Пусто — не узнали
 */
export function modelsNamed(text, names) {
  const none = { models: [], how: null, number: null };
  const parts = partsOf(text);
  if (!parts.length) return none;
  const list = [...new Map(names.filter(Boolean).map((n) => (typeof n === 'string' ? { name: n } : n)).map((n) => [n.name, n])).values()].map(modelOf);
  // Слова и соседние слова вместе («jo lion», «x adv»); марка, приклеенная к модели («mgzs») — отдельно
  const brands = new Set();
  const spans = [];
  const code = new Set();
  // Марки парка, которых нет в BRANDS
  const own = new Map(list.flatMap((m) => m.mark.map((w) => [w, m.mark[0]])));
  const plain = parts.map((p) => {
    if (!p.w) return p;
    if (BRAND_OF.has(p.w) || own.has(p.w)) { brands.add(BRAND_OF.get(p.w) || own.get(p.w)); return { ...p, brand: true }; }
    const glued = p.w.length >= 4 && [...BRAND_OF.keys()].find((b) => b.length >= 2 && p.w.startsWith(b) && p.w.length - b.length >= 2);
    if (glued) { brands.add(BRAND_OF.get(glued)); return { ...p, w: p.w.slice(glued.length) }; }
    return p;
  });
  for (let i = 0; i < plain.length; i += 1) {
    if (!plain[i].w || plain[i].brand) continue;
    let joined = '';
    for (let j = i; j < Math.min(plain.length, i + 3) && plain[j].w && !plain[j].brand; j += 1) {
      joined += plain[j].w;
      if (joined.length < 2 || (j === i && TRIMS.has(joined))) continue;
      spans.push({ i, j, all: readings(joined) });
    }
    const next = plain[i + 1];
    if (plain[i].w.length === 1 && next?.n !== undefined) for (const r of readings(plain[i].w).concat(plain[i].w)) code.add(`${r}${Number(next.raw)}`);
  }
  // «Икс адв» — это X-ADV, а не ADV: сошлось длинное написание — его части отдельно не читаем
  const headSet = new Set(list.flatMap((m) => m.heads));
  const long = spans.filter((s) => s.j > s.i && s.all.some((w) => headSet.has(w)));
  const words = new Set(spans.filter((s) => !long.some((l) => l !== s && l.i <= s.i && l.j >= s.j && l.j - l.i > s.j - s.i)).flatMap((s) => s.all));
  const nums = parts.filter((p) => p.n !== undefined).map((p) => p.n);
  const big = nums.filter((n) => n >= 50);
  // Буквы сразу после числа: CB500X, «CBR 650 RR»
  const tails = parts.flatMap((p, i) => (p.w && p.w.length <= 2 && parts[i - 1]?.n >= 50 && !TRIMS.has(p.w) && !BRAND_OF.has(p.w) ? [look(p.w) || p.w] : []));

  const sameBrand = (m) => !brands.size || !m.brand || brands.has(m.brand);
  const tailBad = (m) => m.tail && m.num && big.includes(m.num) && tails.length > 0 && !tails.some((t) => t[0] === m.tail);
  const pick = (hit, how) => {
    if (!hit.length) return null;
    let number = 'none';
    let left = hit.filter((m) => !tailBad(m));
    if (!left.length) return null;
    const sized = (m) => m.num !== null && m.num >= 50;
    if (big.length) {
      // «Tracer900» — это Tracer 9: у части марок в названии объём в сотнях
      const ok = left.filter((m) => (sized(m) ? big.includes(m.num) : m.num >= 2 && big.includes(m.num * 100)));
      if (ok.length) { left = ok; number = 'ok'; }
      else if (new Set(left.map((m) => m.name)).size === 1) number = sized(left[0]) || left[0].num !== null ? 'off' : 'ok';
      else return null;       // «ADV 150»: в парке 160 и 350 — которая, неизвестно
    } else if (nums.length) {
      const ok = left.filter((m) => m.num !== null && nums.includes(m.num));
      if (ok.length) { left = ok; number = 'ok'; }
    }
    // Комплектация помогает, только когда моделей несколько: «Ranger Ultra» — Ranger Expedition Ultra
    if (left.length > 1) {
      const said = new Set(parts.filter((p) => p.w).map((p) => p.w));
      const score = (m) => m.trims.filter((t) => said.has(t)).length;
      const best = Math.max(...left.map(score));
      if (best) left = left.filter((m) => score(m) === best);
    }
    return { models: [...new Set(left.map((m) => m.name))], how, number };
  };

  const exact = list.filter((m) => m.heads.some((h) => words.has(h)) || (m.code && code.has(m.code)));
  // Слово модели точное: марку могли перепутать («Honda XMAX») — но если с нужной маркой есть, берём её
  const branded = exact.filter(sameBrand);
  if (exact.length) return pick(branded.length ? branded : exact, 'exact') || none;
  // Слово из 4 букв («xadb 750») — только вместе с верным числом: иначе NMAX станет XMAX
  const typo = list.filter((m) => sameBrand(m) && m.heads.some((h) => [...words].some((w) => likeWord(w, h) && (Math.max(w.length, h.length) >= 5 || (m.num >= 50 && big.includes(m.num))))));
  if (typo.length) return pick(typo, 'typo') || none;
  // Только марка (и число): «Lambretta 200», «MG 3», «Cyclone»
  if (brands.size === 1) {
    const mine = list.filter((m) => m.brand && brands.has(m.brand));
    const byNum = mine.filter((m) => m.num !== null && nums.includes(m.num));
    // «Honda PCX»: сразу за маркой незнакомое слово — модели такой в парке нет. Слова перед маркой («bring the Haval») не мешают
    const unknown = plain.some((p, i) => p.brand && plain[i + 1]?.w && !plain[i + 1].brand && plain[i + 1].w.length >= 2 && !TRIMS.has(plain[i + 1].w) && !LINK_WORDS.has(plain[i + 1].w));
    if (byNum.length === 1 && !unknown) return { models: [byNum[0].name], how: 'brand', number: 'ok' };
    if (mine.length && !unknown && (mine.length === 1 || !nums.length)) return { models: mine.map((m) => m.name), how: 'brand', number: big.length && mine[0].num ? 'off' : 'none' };
  }
  return none;
}

/* ------------------------------------------------------------ Машины парка */

const cardName = (v) => [v.brand, v.model].filter(Boolean).join(' ');
/** Название модели машины: для клиента («Honda ADV 350»), нет его — марка и модель из карточки */
export const vehicleModel = (v) => v.clientModel || cardName(v);
/** Модели парка для modelsNamed: название и как машины названы в карточках (там бывает комплектация) */
export function fleetNames(vehicles) {
  const out = new Map();
  for (const v of vehicles) {
    const name = vehicleModel(v);
    if (!name) continue;
    if (!out.has(name)) out.set(name, { name, also: [], brand: v.brand || '' });
    const card = cardName(v);
    if (card && card !== name && !out.get(name).also.includes(card)) out.get(name).also.push(card);
  }
  return [...out.values()];
}
/** Все слова из названий парка: «Honda CR-V» → honda, cr, v, crv — чтобы отличить название от обычного текста */
export function vehicleWords(vehicles) {
  const out = new Set();
  for (const { name, also } of fleetNames(vehicles)) {
    for (const n of [name, ...also]) {
      const parts = n.toLowerCase().normalize('NFKC').match(/\p{L}+|\p{N}+/gu) || [];
      parts.forEach((p, i) => { out.add(p); for (let j = i + 1, w = p; j < Math.min(parts.length, i + 3); j += 1) { w += parts[j]; out.add(w); } });
    }
  }
  return out;
}
/** Слово — часть названия машины: марка, модель, комплектация или число из названия («адвшка», «ADV350», «Yamahа») */
export function isVehicleWord(word, words) {
  return (String(word).toLowerCase().match(/\p{L}+|\p{N}+/gu) || []).every((w) => words.has(w) || BRAND_OF.has(w) || TRIMS.has(w)
    || (/^\p{L}/u.test(w) && readings(w).some((r) => words.has(r) || BRAND_OF.has(r) || [...words].some((x) => likeWord(r, x)))));
}
/** Название из отчёта — про эту машину? true / false (другая модель парка) / null — не узнали или объём другой («ADV 150») */
export function saysVehicle(said, v, vehicles) {
  const { models, number } = modelsNamed(said, fleetNames(vehicles));
  return models.length && number !== 'off' ? models.includes(vehicleModel(v)) : null;
}
/** Цвет машины: поле «Цвет» в карточке, нет — слово в названии («JOLION Grey», «ADV 350 серый») */
export function vehicleColours(v) {
  const own = coloursIn(v.color);
  return own.length ? own : coloursIn(`${v.model || ''} ${v.wsName || ''}`);
}
