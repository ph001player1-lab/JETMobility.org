/**
 * 🗺 Доставка и забор — только по Пхукету (решение владельца 02.01.2027). На Панган, Самуи и в другие места за пределами
 * Пхукета технику не привозим и оттуда не забираем. Сам клиент поехать туда может, вернуть — на Пхукете.
 * Раньше правило компании разрешало «по запросу», и боты обещали привезти скутер на Самуи и забрать там машину.
 * Теперь ответ с таким обещанием — или с «уточню у менеджера, довезём ли» — клиенту не уйдёт. Узнаём по словам, с опечатками,
 * на четырёх языках. Чистые функции, без базы: их проверяет библиотека диалогов (dialogLibrary.js) перед каждой выкаткой.
 */

/** Что ответить вместо неверного */
export const ZONE_RULE = {
  ru: 'Доставляем и забираем технику только на Пхукете. На Панган, Самуи и в другие места не привозим и оттуда не забираем. Поехать туда самостоятельно можно, доплаты за выезд нет, а вернуть технику нужно на Пхукете.',
  en: 'We deliver and collect vehicles in Phuket only. We do not bring them to Koh Phangan, Koh Samui or other places, and we do not collect them there. You are welcome to travel there yourself at no extra fee, and the vehicle is returned in Phuket.',
  th: 'เราส่งและรับรถเฉพาะในภูเก็ตเท่านั้น ไม่มีบริการส่งหรือรับรถที่เกาะพะงัน เกาะสมุย หรือที่อื่นค่ะ ลูกค้าขับไปเองได้ ไม่มีค่าใช้จ่ายเพิ่ม และคืนรถที่ภูเก็ต',
  zh: '我们只在普吉岛送车和取车，不送车到帕岸岛、苏梅岛或其他地方，也不在那里取车。您可以自己开车前往，不另收费，还车须在普吉岛。'
};

/** Клиент назвал место за пределами Пхукета: после правила — куда привезти */
export const ZONE_ASK = {
  ru: 'Куда на Пхукете вам привезти технику и примерно к какому времени? Или заберёте сами в нашем офисе?',
  en: 'Where in Phuket should we deliver it, and at about what time? Or will you pick it up at our office?',
  th: 'ให้ส่งรถที่ไหนในภูเก็ต และประมาณกี่โมงคะ? หรือสะดวกมารับเองที่ออฟฟิศคะ?',
  zh: '请问送到普吉岛哪里、大概几点？还是您到我们门店自取？'
};

/* ------------------------------------------------ Места */

const W = (words) => `(?<![\\p{L}])(?:${words})(?![\\p{L}])`;
const PLACES = [
  W('п[ао]?н?х?[ао]?нг[ао]н\\p{L}*|пхаган\\p{L}*|самуи|самуй|самуя|саму[ий]{2}|самои|ко\\s*тао|крабь?и|пхи-?\\s?пхи|као-?\\s?лак\\p{L}*|бан[гк]кок\\p{L}*|патта\\p{L}*|самет|ланта|ланту|ланте|ланты|яо\\s*(?:яй|ной)|сурат\\p{L}*|донсак\\p{L}*|пангнга|пханг\\s*нга|хат\\s*яй|чавенг\\p{L}*|ламай|хаад?\\s*рин|т[хо]?онг?\\s*сала|боп?хут'),
  W('(?:koh?\\s*)?pha?\\s?n?gh?an|(?:koh?\\s*)?sam[uo]i|koh?\\s*tao|krabi|phi\\s?-?phi|khao\\s?-?lak|bangkok(?!\\s+(?:bank|time))|pattaya|(?:koh?\\s*)?lanta|yao\\s*(?:yai|noi)|surat(?:\\s*thani)?|don\\s?sak|pha?ng?\\s*nga|hat\\s*yai|chaweng|lamai|haad?\\s*rin|thong\\s*sala|bo\\s?phut'),
  'พะงัน|สมุย|เกาะเต่า|กระบี่|พีพี|เขาหลัก|กรุงเทพ|พัทยา|ลันตา|สุราษฎร์|ดอนสัก|พังงา|苏梅|帕岸|甲米|皮皮|考拉克|曼谷|芭提雅'
].join('|');
const FAR = new RegExp(PLACES, 'iu');
/** Названо ли место за пределами Пхукета */
export const farPlace = (text) => FAR.test(String(text || ''));

// «За пределы Пхукета», «на другой остров», «на острова» — тоже не Пхукет; «по острову» — он и есть
const AWAY = new RegExp(`${PLACES}|${W('(?:за\\s+предел\\p{L}*|вне|outside(?:\\s+of)?|beyond|off)\\s+(?:пх[уy]кет\\p{L}*|phuket)|друг\\p{L}*\\s+остров\\p{L}*|(?:на|соседн\\p{L}*)\\s+острова|островам|островах|(?:an)?other\\s+islands?|(?:the\\s+)?islands|материк\\p{L}*|mainland')}|其他岛|其他地方|เกาะอื่น|ที่อื่น`, 'giu');
const HOME = new RegExp(W('(?:на|по)\\s+(?:всему\\s+|нашему\\s+)?остров[уе]|(?:on|around|across)\\s+the\\s+island|пх[уy]кет\\p{L}*|ph?uket|(?:у|к)\\s+нас|(?:к\\s+)?нам|офис\\p{L}*|(?:our\\s+)?office|здесь|сюда|here|back\\s+to\\s+us|to\\s+us|with\\s+us'), 'giu');

/* ------------------------------------------------ Слова */

const CAR = /^(?:машин\p{L}*|авто\p{L}*|техник\p{L}*|скутер\p{L}*|байк\p{L}*|мото\p{L}*|пикап\p{L}*|транспорт\p{L}*|е[её]|его|их|cars?|bikes?|scooters?|motor\p{L}*|vehicles?|pickups?|trucks?|it|them)$/u;
const MONEY = /^(?:зал[оа][гк]\p{L}*|д[еи]поз\p{L}*|д[еи]н[ье]г\p{L}*|предоплат\p{L}*|сумм\p{L}*|разниц\p{L}*|deposit\p{L}*|money|prepay\p{L}*|refund\p{L}*|difference)$/u;
const KINDS = [
  // Привезти, забрать, выдать, вернуть
  ['V', /^(?:д[оа]ст[ао]в\p{L}*|(?:при|под|за|от|до|пере)в[её]з\p{L}*|(?:при|под|пере)воз\p{L}*|при[гн][оа]н\p{L}*|пригна\p{L}*|забер\p{L}*|забир\p{L}*|забра\p{L}*|забор|забора|выдач\p{L}*|выда(?:ть|дим|ем|ют|дут)|возврат\p{L}*|верн(?:уть|ите|ете|ем|у)|сда(?:ть|дите|ете|вать)|сдач\p{L}*|получ(?:ить|ите|ать|ени\p{L}*)|передач\p{L}*|deliver\p{L}*|d[ei]l[ie]{1,2}v[ei]?r\p{L}*|bring\p{L}*|brought|collect\p{L}*|pick-?ups?|picking-?up|drop-?offs?|return|returning|returned|returns|hand-?overs?)$/u],
  // Эти слова — о технике, только когда она названа рядом
  ['v', /^(?:отправ\p{L}*|переда(?:ть|дим|ем|м|дут)|приня(?:ть|м|мут)|остав\p{L}*|send\p{L}*|ship\p{L}*|leave|leaving|drop|dropping|hand)$/u],
  ['N', /^(?:не|ни|нет|нельзя|н[еи]возможн\p{L}*|кроме|без|no|not|never|cannot|unable|nor|neither|without|\p{L}+n['’]?t)$/u],
  ['S', /^(?:знаю|обеща\p{L}*|увер\p{L}*|гарант\p{L}*|точно|know|promise|sure|guarantee|certain)$/u],
  ['G', /^(?:верн\p{L}*с[яь]|возвращ\p{L}*с[яь]|come|coming|(?:по|до|у|вы|про|при|съ?)?е(?:хать|ду|дем|дете|дут|дешь|здить|здите|зжать|зжаете|зд\p{L}*|хали)|(?:вы|про|до|у|при|пере)е?зжа\p{L}*|вы[её]зд\p{L}*|пои?езд\p{L}*|путешеств\p{L}*|отд[ыо]х\p{L}*|дорог\p{L}*|паром|пароме|парома|переправ\p{L}*|driv\p{L}*|go|going|travel\p{L}*|trips?|rid(?:e|es|ing)|visit\p{L}*|explor\p{L}*|ferry|ferries|way|stay\p{L}*)$/u],
  ['K', /^(?:но|а|однако|зато|but|while|whereas|however|;)$/u],
  ['M', /^(?:менеджер\p{L}*|уточн\p{L}*|провер\p{L}*|подтверд\p{L}*|managers?|check\p{L}*|confirm\p{L}*|quote)$/u],
  ['T', /^(?:там|туда|оттуда|there)$/u],
  ['W', /^(?:мы|наш\p{L}*|водител\p{L}*|курьер\p{L}*|we|we['’](?:ll|d|ve)|our|drivers?)$/u]
];
const WE_TAKE = /^(?:take|taking|drive|driving|transport)$/u;
const FARK = 'дальнееместо', HOMEK = 'нашеместо';
/** ours — говорим мы: «мы везём машину на Самуи»; у клиента «мы возьмём машину на Самуи» — это поездка */
function tokens(s, ours = true) {
  const plain = String(s).toLowerCase().replace(/ё/g, 'е').replace(/pick(?:ing|ed)?\s+(?:(it|them|the\s+\p{L}+|your\s+\p{L}+)\s+)?up/gu, 'pickup $1').replace(/hand(?:ing|ed)?\s+(?:it\s+)?over/gu, 'handover').replace(/drop(?:ping|ped)?\s+(?:it\s+|the\s+\p{L}+\s+)?(?:it\s+)?off/gu, 'dropoff')
    .replace(AWAY, ` ${FARK} `).replace(HOME, ` ${HOMEK} `);
  const t = (plain.match(/\p{L}[\p{L}\p{M}'’]*(?:-\p{L}[\p{L}\p{M}]*)*|[,—–:;()]|(?<=\s)-(?=\s)/gu) || [])
    .map((w) => ({ w, k: w === FARK ? 'F' : w === HOMEK ? 'H' : /^[,—–:()-]$/.test(w) ? ',' : (/(?:ся|сь)$/.test(w) ? null : KINDS.find(([k, re]) => 'Vv'.includes(k) && re.test(w))?.[0]) || KINDS.find(([k, re]) => !'Vv'.includes(k) && re.test(w))?.[0] || 'O' }));
  const near = (i, n, re) => t.slice(Math.max(0, i - n), i + n + 1).some((x) => re.test(x.w));
  t.forEach((x, i) => {
    if (x.k === 'v') x.k = near(i, 3, CAR) ? 'V' : 'O';
    // «Вернём залог» — о деньгах; «водитель везёт машину на Самуи» — о доставке
    const left = t.slice(Math.max(0, i - 3), i);
    if (x.k === 'V' && [...t.slice(i + 1, i + 4), ...left.slice(left.findLastIndex((y) => y.k === ',') + 1)].some((y) => MONEY.test(y.w))) x.k = 'O';
    if (ours && WE_TAKE.test(x.w) && left.some((y) => y.k === 'W')) x.k = 'V';
  });
  return t;
}
const sentences = (text) => String(text || '').replace(/<[^>]+>/g, ' ').match(/[^.!?。！？\n]+(?:\.(?=[a-zа-я\d])[^.!?。！？\n]+)*[.!?。！？]*/giu)?.map((s) => s.trim()).filter(Boolean) || [];

/* ------------------------------------------------ Что к чему относится */

/** «Поехать на Самуи», «на Самуи можно съездить», «паром на Самуи» — место поездки, а не доставки */
function travel(t, i) {
  for (const step of [-1, 1]) {
    for (let j = i + step, n = 0; t[j] && n < 4; j += step, n += 1) {
      if (['V', 'K', ',', 'F', 'H'].includes(t[j].k)) break;
      if (t[j].k === 'G') return true;
    }
  }
  return false;
}
/** Куда «привезти» или «забрать»: 'F' — за пределы Пхукета, 'H' — Пхукет, null — не сказано. last — место из прошлых предложений */
function placeOf(t, i, last) {
  let best = null;
  for (const step of [1, -1]) {
    let cost = 0;
    for (let j = i + step; t[j] && cost < 12; j += step) {
      const { k } = t[j];
      cost += k === 'K' ? 9 : k === ',' ? 2.5 : 1;
      if (k === 'G' && step > 0) break;
      const seen = k === 'F' ? (travel(t, j) ? null : 'F') : k === 'H' ? 'H' : k === 'T' ? t.slice(0, j).findLast((x) => 'FH'.includes(x.k))?.k || last : null;
      if (!seen) continue;
      // Предлог с местом чаще стоит после слова: при равенстве верим правому
      const c = cost + (step < 0 ? 0.5 : 0);
      if (!best || c < best.c) best = { c, k: seen, at: j };
      break;
    }
  }
  return best;
}
/** Есть ли слово такого вида в той же мысли: до «а», «но», двоеточия и тире */
function sameThought(t, i, kind) {
  const end = (x) => !x || x.k === 'K' || /^[:—–-]$/.test(x.w);
  for (const step of [-1, 1]) for (let j = i + step; !end(t[j]); j += step) if (t[j].k === kind) return true;
  return false;
}
/** «Не привозим», «привезти на Самуи не сможем» — в той же части предложения. «Обещать не могу» и «точно не знаю» — не отказ */
function denied(t, i, at) {
  const [from, to] = [Math.min(i, at), Math.max(i, at)];
  const stop = (k) => k === 'K';
  const no = (j) => t[j].k === 'N' && !t.slice(Math.max(0, j - 2), j + 4).some((x) => x.k === 'S');
  for (let j = from; j <= to; j += 1) if (no(j)) return true;
  for (let j = from - 1, n = 0; j >= 0 && !stop(t[j].k) && n < 8; j -= 1, n += 1) { if (no(j)) return true; if (t[j].k === ',' && !'FVH'.includes(t[j - 1]?.k || 'O')) break; }
  for (let j = to + 1, n = 0; t[j] && !stop(t[j].k) && n < 7; j += 1, n += 1) if (no(j)) return true;
  return false;
}

const ASIAN = { V: /ส่ง|รับรถ|ไปรับ|คืนรถ|รับคืน|送车|送到|取车|还车|送过去|接车/u, N: /ไม่|ห้าม|เฉพาะ|เท่านั้น|不|无法|只|仅|须在/u, H: /ภูเก็ต|普吉/u, M: /ผู้จัดการ|经理|确认/u };
const asian = (s) => /[\u0e01-\u0e3a\u0e40-\u0e4e\u4e00-\u9fff]/u.test(s);

/** Каждое «привезти/забрать» за пределами Пхукета: [{ sentence, denied, manager }] и последнее место текста */
function farService(text, last = null, ours = true) {
  const out = [];
  let place = last;
  for (const sentence of sentences(text)) {
    if (asian(sentence)) {
      const far = new RegExp(AWAY.source, 'iu').test(sentence);
      if (far && ASIAN.V.test(sentence)) out.push({ sentence, denied: ASIAN.N.test(sentence) || ASIAN.H.test(sentence), manager: ASIAN.M.test(sentence) });
      if (far) place = 'F';
      continue;
    }
    const t = tokens(sentence, ours);
    const manager = t.some((x) => x.k === 'M');
    let any = false;
    t.forEach((x, i) => {
      if (x.k !== 'V') return;
      const p = placeOf(t, i, place);
      if (p?.k !== 'F') return;
      any = true;
      out.push({ sentence, denied: denied(t, i, p.at), manager });
    });
    // «Доставка по Пхукету, а возможность для Пангана подтвердит менеджер»
    if (!any && manager && t.some((x) => x.k === 'V') && t.some((x, i) => x.k === 'F' && !travel(t, i) && !t.slice(Math.max(0, i - 3), i).some((y) => y.k === 'N') && sameThought(t, i, 'M'))) out.push({ sentence, denied: false, manager: true });
    place = t.findLast((x) => 'FH'.includes(x.k))?.k || place;
  }
  return { list: out, place };
}

/** Клиент просит привезти или забрать технику за пределами Пхукета. before — что он прочёл перед этим */
export const asksFarDelivery = (text, before = '') => String(text || '').length <= 1500 && farService(text, farService(before).place, false).list.some((x) => !x.denied);

/** Место получения или возврата, которое назвал клиент, — за пределами Пхукета («потом едем на Самуи» — нет) */
export const farDelivery = (text) => sentences(text).some((s) => (asian(s) ? FAR.test(s) : (() => { const t = tokens(s, false); return t.some((x, i) => x.k === 'F' && !travel(t, i)); })()));

const YES = /(?<!\p{L})(?:да|ага|конечно|можно|можем|сможем|хорошо|без проблем|договорились|организуем|yes|yep|sure|of course|no problem|certainly|we can|okay|ok)(?!\p{L})|ได้ค่ะ|ได้เลย|ได้ครับ|可以|没问题/iu;
const LATER = /(?<!\p{L})(?:уточн\p{L}*|провер\p{L}*|менеджер\p{L}*|check\p{L}*|manager)(?!\p{L})/iu;

/**
 * Обещает ли ответ доставку или забор за пределами Пхукета: [{ why: 'said' | 'manager' | 'agreed', sentence }]. Пусто — всё верно.
 * 'manager' — не обещает, но отправляет спрашивать: ответ один для всех, ждать клиенту нечего.
 * client — последние слова клиента, before — сообщение бота перед ними: простое «да, можно» — тоже обещание
 */
export function zoneFlaws(text, { client = '', before = '' } = {}) {
  const { list } = farService(text, client ? farService(client, farService(before).place, false).place : null);
  const bad = new Map();
  for (const x of list) if (!x.denied && !bad.has(x.sentence)) bad.set(x.sentence, { why: x.manager ? 'manager' : 'said', sentence: x.sentence });
  if (bad.size) return [...bad.values()];
  if (!client || !asksFarDelivery(client, before)) return [];
  // Отказ или «на Пхукете» — это ответ
  if (list.some((x) => x.denied) || new RegExp(HOME.source, 'iu').test(String(text).toLowerCase()) || ASIAN.H.test(text)) return [];
  const s = sentences(text).find((x) => YES.test(x) || LATER.test(x));
  return s ? [{ why: LATER.test(s) ? 'manager' : 'agreed', sentence: s }] : [];
}
