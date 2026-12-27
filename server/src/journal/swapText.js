/**
 * ============================================================================
 * «Пересадили: первая машина идёт в сервис» — как это узнать в отчёте (решение владельца 28.12)
 * ============================================================================
 * 24.12 в отчёте «Changed the bikes» написали «We will change the bikes after service for xadv750 is done», а портал
 * показал первую машину «свободна»: такую фразу код не понимал. Теперь её ищет этот код — без ИИ и без базы:
 *  - обещают вернуть клиенту первую машину после сервиса: «after service», «когда починим — поменяем обратно»;
 *  - нужна починка: «needs repairing», «need to fix the high beam», «нужно заменить ремень»;
 *  - она уже там: «at the service station», «delivered to … for service», «отвезли в ремонт»;
 *  - мастерская: «workshop cannot fix it»; просьба механику: «pls check and fix …».
 * С опечатками, по-русски и по-английски. НЕ ремонт: прошедшее («changed back after service»), «no need to fix»,
 * «no serious problem», условие («if it needs repair»), вопрос, фраза о другой машине (её номер или модель).
 * Каждое слово предложения получает букву-смысл, правила смотрят на порядок букв.
 * ============================================================================
 */
import { nearest, unmix } from './words.js';
import { modelsNamed } from '../vehicleNames.js';
import { serviceDoneFor } from './parse.js';

// Буква → слова. Порядок важен: точное слово ищем во всех списках, потом — с одной опечаткой
const WORDS = {
  A: ['after', 'when', 'once', 'после', 'когда', 'как только'],
  S: ['service', 'servicing', 'services', 'maintenance', 'repairs', 'сервис', 'сервиса', 'сервисе', 'сервису', 'сервисом', 'ремонт', 'ремонта', 'ремонте', 'ремонту', 'ремонтом', 'починка', 'починки', 'починке', 'починку',
    'обслуживание', 'обслуживания', 'обслуживании', 'техобслуживание', 'техобслуживания'],
  F: ['fix', 'fixing', 'repair', 'repairing', 'repare', 'починить', 'отремонтировать', 'ремонтировать', 'починим', 'отремонтируем', 'починят', 'отремонтируют', 'чинить'],
  R: ['replace', 'replacing', 'заменить', 'сменить', 'замена', 'замены', 'замену'],
  Q: ['fixed', 'repaired', 'replaced', 'serviced', 'починили', 'отремонтировали', 'заменили', 'починен', 'починена'],
  C: ['change', 'changing', 'swap', 'give', 'return', 'exchange', 'поменять', 'вернуть', 'отдать', 'пересадить'],
  W: ['поменяем', 'вернем', 'отдадим', 'пересадим', 'обменяем', 'меняем', 'поменяю', 'верну', 'поменяемся'],
  H: ['changed', 'gave', 'returned', 'swapped', 'exchanged', 'поменяли', 'вернули', 'отдали', 'пересадили', 'обменяли', 'поменял', 'вернул'],
  N: ['need', 'needs', 'needed', 'must', 'require', 'requires', 'required', 'нужно', 'нужен', 'нужна', 'нужны', 'надо', 'нада', 'требуется', 'требует', 'необходимо', 'необходим'],
  T: ['problem', 'problems', 'broken', 'broke', 'leak', 'leaks', 'leaking', 'overheat', 'overheating', 'overheated', 'damaged', 'issue', 'issues', 'проблема', 'проблемы', 'сломан', 'сломана', 'сломался', 'сломалась', 'поломка', 'течет', 'течь', 'перегрев', 'перегревается'],
  P: ['workshop', 'workshops', 'dealer', 'dealers', 'dealership', 'мастерская', 'мастерской', 'мастерскую', 'дилер', 'дилера', 'дилеру', 'автосервис', 'автосервисе', 'автосервис'],
  V: ['delivered', 'sent', 'send', 'sending', 'took', 'taken', 'brought', 'отвезли', 'отправили', 'сдали', 'отдали', 'отвез', 'везем', 'поставили', 'загнали', 'едет', 'поехал', 'поехала', 'уехал', 'уехала', 'повезли'],
  I: ['in', 'at', 'to', 'в', 'на'],
  L: ['please', 'pls', 'plz', 'plese', 'пожалуйста', 'плиз'],
  G: ['will', 'going', 'shall', 'gonna', 'should', 'can', 'будем', 'будет', 'сможем', 'можем'],
  B: ['back', 'обратно', 'назад'],
  E: ['done', 'ready', 'finished', 'completed', 'finish', 'готов', 'готова', 'готово', 'закончен', 'закончится', 'закончат'],
  U: ['was', 'were', 'been', 'from', 'был', 'была', 'из', 'came'],
  O: ['no', 'not', 'without', 'never', 'dont', 'doesnt', 'didnt', 'isnt', 'не', 'нет', 'без'],
  Y: ['if', 'unless', 'если', 'whether'],
  // Что меняют: саму машину (это пересадка, а не починка) или бумаги и деньги
  K: ['bike', 'bikes', 'car', 'cars', 'vehicle', 'vehicles', 'scooter', 'scooters', 'motorbike', 'motorbikes', 'байк', 'байки', 'байков', 'машину', 'машины', 'машина', 'скутер', 'скутеры', 'авто', 'мотоцикл', 'мотоциклы'],
  M: ['price', 'contract', 'contracts', 'document', 'documents', 'date', 'dates', 'payment', 'deposit', 'amount', 'цену', 'договор', 'документ', 'документы', 'дату', 'оплату', 'залог', 'сумму']
};
const EXACT = new Map();
for (const [k, list] of Object.entries(WORDS)) for (const w of list) if (!EXACT.has(w)) EXACT.set(w, k);
// Опечатки ищем только в длинных словах; настоящие похожие слова опечаткой не считаем
const LONG = [...EXACT.keys()].filter((w) => w.length >= 5 && !w.includes(' '));
const REAL = new Set(['served', 'serves', 'charge', 'charged', 'charging', 'chance', 'chained', 'alter', 'later', 'water', 'dates', 'wheel', 'where', 'whole', 'place', 'places', 'placed', 'seven', 'since', 'senior', 'sends', 'rented',
  'ready', 'read', 'reading', 'breaks', 'brakes', 'brake', 'break', 'booked', 'looks', 'leads', 'leave', 'leaves', 'bring', 'deals', 'deal', 'steal', 'money', 'given', 'gives', 'giver', 'being', 'doing', 'going', 'items', 'prices',
  'другой', 'другая', 'время', 'вернулся', 'вернулась', 'нужды', 'течение', 'менее', 'меня', 'менял', 'отдам', 'отдел', 'готовы']);
const letterOf = (w) => {
  const hit = EXACT.get(w);
  if (hit) return hit;
  // «Afer», «aftr» — частая опечатка в коротком слове
  if (/^aft?e?r?$/.test(w) && w.length === 4) return 'A';
  if (w.length < 5 || REAL.has(w)) return 'x';
  const near = nearest(w, LONG, w.length >= 9 ? 2 : 1);
  return near ? EXACT.get(near) : 'x';
};

const low = (s) => unmix(s).toLowerCase().replace(/ё/g, 'е').replace(/['’`]/g, '');

/** Предложение → буквы смысла: «we will change the bikes after service» → «xGCxKAS» */
export function lettersOf(sentence) {
  const s = low(sentence).replace(/как\s+только/g, 'когда').replace(/\b(we|ill|he|she|they|it)ll\b/g, '$1 will').replace(/service\s+(station|cent(er|re)|shop)s?/g, 'service');
  const raw = s.match(/[\p{L}\p{M}]+/gu) || [];
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    // Слово, разорванное пробелом: «ser vice», «ре монт»
    if (raw[i + 1] && !EXACT.has(raw[i]) && !EXACT.has(raw[i + 1]) && LONG.includes(raw[i] + raw[i + 1])) { out += EXACT.get(raw[i] + raw[i + 1]); i += 1; continue; }
    out += /^отдали?$/.test(raw[i]) ? 'D' : letterOf(raw[i]);
  }
  // «Отдали в сервис» — отвезли; «отдали клиенту» — уже вернули
  return out.replace(/D(?=x{0,3}I[xK]{0,2}[SP])/g, 'V').replace(/D/g, 'H');
}

/** О чём предложение: { back } — первая машина идёт в сервис (back — обещали вернуть её клиенту) или null */
export function serviceSentence(sentence) {
  const s = low(sentence);
  if (/\?\s*$/.test(s)) return null;
  if (/ต้อง.*ซ่อม|ส่ง.*ซ่อม|หลัง.*ซ่อม|กำลังซ่อม/.test(s)) return { back: /หลัง/.test(s) };
  const c = lettersOf(sentence);
  if (/Y/.test(c)) return null;
  const past = /H/.test(c) && !/[GWCN]/.test(c);
  // «Поменяем обратно после сервиса», «will be ready after repair»
  if (!past && /A[^A]{0,5}[SFQ]/.test(c) && /[CWBE]/.test(c.replace(/A[^A]{0,5}[SFQ]/, ''))) return { back: /[CWB]/.test(c) };
  const need = /(^|[^O])N([^OA]{0,5}?)([FSQR]|C(?!x{0,2}[KM]))(.{0,4})/.exec(c);
  if (need && !/^O|O$/.test(need[1]) && !/ON/.test(c)) {
    const [, , , verb, tail] = need;
    const parts = verb === 'R' || verb === 'C';
    // «Need to change the pipe which is leaking» — починка; «need to change the bikes» — пересадка
    if (!(parts && /^x{0,2}[KM]/.test(tail)) && !/^x{0,2}M/.test(tail) && (verb !== 'C' || /T/.test(c))) return { back: false };
  }
  // «Repair needed», «требуется ремонт»
  if (/(^|[^O])[SF]x?N/.test(c) && !/O/.test(c)) return { back: false };
  // «At the GWM service station», «в ремонте»; «was in service», «из сервиса» — уже нет
  if (/(^|[^UO])x?I[xK]{0,2}[SP]/.test(c) && !/[UE]/.test(c.replace(/UV/g, 'V').split(/I[xK]{0,2}[SP]/)[0].slice(-3)) && !/^[^I]*O/.test(c) && !past && !/[QH]/.test(c)) return { back: false };
  // «Delivered to Andrei for service», «отвезли в ремонт»
  if (/V.{0,5}[SP]/.test(c) && !/O[^V]{0,2}V/.test(c)) return { back: false };
  // «Workshop cannot fix it», «suggested to fix it at the dealer»
  if (/P.*F|F.*P/.test(c)) return { back: false };
  // «Pls check and fix the CBR650R»
  if (/L.{0,3}F(?!x{0,2}M)/.test(c)) return { back: false };
  return null;
}

// Подписи и строки отчёта, а не фраза: «From: …», «Fuel: …», «Changed the bikes»
const LABEL = /^\s*(?:[-•*]\s*)?(?:from|to|location|fuel|mileage|km|contact|deposit|rent|total|delivery|received|payment|note|from\s+date|to\s+date|time|helmets?|откуда|куда|с|на|топливо|пробег|контакт|залог|аренда|место)\s*[:;=]/i;
const HEAD = /^\s*[*_]*\s*(?:chang|swap|поменя|пересад|замен)\p{L}*(?:\s+(?:the|to|back|bikes?|cars?|vehicles?|scooters?|байк\p{L}*|машин\p{L}*))*\s*[*_.!]*\s*$/iu;

/**
 * Пересадка: первая машина (from — номер) идёт в сервис: { say, back } или null.
 * plates — остальные номера отчёта; names — { from: модель первой, to: [модели вторых] }
 */
export function swapService(text, { from, plates = [], names = {} } = {}) {
  const body = String(text || '').replace(/\r/g, '');
  const key = String(from || '').replace(/\D/g, '');
  if (!body || !key || serviceDoneFor(body, key)) return null;
  const digits = (p) => String(p || '').replace(/\D/g, '');
  const others = new Set(plates.map(digits).filter((p) => p && p !== key));
  const to = (names.to || []).filter((n) => n && n !== names.from);
  let hit = null;
  for (const line of body.split('\n')) {
    const said = line.replace(/@~?[\p{L}\d_.-]+/gu, ' ').replace(/[\p{Extended_Pictographic}️*_]/gu, ' ').trim();
    if (!said || HEAD.test(said)) continue;
    const phrase = LABEL.test(said) ? (/^\s*note/i.test(said) ? said.replace(LABEL, '') : '') : said;
    for (const part of phrase.split(/(?<=[!?;])\s*|(?<=\p{L}{2,}[.…]+)\s*/u)) {
      if (!part.trim()) continue;
      const found = serviceSentence(part);
      if (!found) continue;
      // Номер в фразе — чужой машины: сказано не о первой
      const nums = [...part.matchAll(/#\s*(\d{2,5})/g)].map((m) => m[1]).concat((part.match(/\b\d{3,5}\b/g) || []).filter((n) => others.has(n) || n === key));
      if (nums.length && nums.some((n) => n !== key)) continue;
      if (!nums.length && to.length && names.from) {
        const m = modelsNamed(part, [names.from, ...to]).models;
        if (m.length && !m.includes(names.from)) continue;
      }
      hit = { say: part.trim(), back: Boolean(hit?.back || found.back), named: Boolean(nums.length || (names.from && modelsNamed(part, [names.from, ...to]).models.length === 1)) || Boolean(hit?.named) };
      if (hit.back) return hit;
    }
  }
  return hit;
}
