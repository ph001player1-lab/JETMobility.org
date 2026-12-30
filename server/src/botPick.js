/**
 * Какую модель выбрал клиент — решает код по понятному порядку, а не догадка (решение владельца 30.12).
 * Ошибки декабря: «Да» на «Оформляем Tracer?» → «какой вариант вы выбрали?»; «Forza 300» — не узнал, в каталоге она
 * «Honda Forza 300»; ИИ верно понял MG HS, а код заменил на Ford Ranger, о котором говорили раньше.
 * Названия читаем как в отчётах группы (vehicleNames.js): русский и английский, опечатки, без марки.
 */
import { modelsNamed } from './vehicleNames.js';

const compact = (v) => String(v || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const uniq = (list) => [...new Set(list.filter(Boolean))];
const same = (a, b) => compact(a) === compact(b);

/** Модели из списка, названные в тексте: полным названием или коротко («Forza 300», «рейнджер», «mgzs») */
export function namedModels(text, models) {
  const list = uniq(models);
  const said = compact(text);
  if (!said || !list.length) return [];
  // Полное название; «MG ZS» внутри «MG ZS EV» отдельно не считаем
  const full = list.filter((m) => compact(m).length >= 3 && said.includes(compact(m)));
  const hits = full.filter((m) => !full.some((o) => o !== m && compact(o).length > compact(m).length && compact(o).includes(compact(m))));
  // Каждую часть фразы читаем отдельно: «Forza 300 или ADV 350» — это две модели
  const parts = String(text || '').split(/[\n,;/]|\s(?:или|либо|or|vs|и|and|หรือ|或|还是)\s/iu).filter((p) => p.trim());
  for (const p of parts) {
    const m = modelsNamed(p, list);
    // Число не то («Forza 400») или названа только марка — это не выбор
    if (m.models.length === 1 && m.number !== 'off' && m.how !== 'brand') hits.push(m.models[0]);
  }
  return uniq(hits);
}

// Слова вокруг названия, когда клиент просто выбирает: «нет, лучше Forza 300», «давайте тогда ADV»
const NOT = /(?<!\p{L})(?:не|not|don['’]?t|dont|без|without)(?!\p{L})|ไม่|不/iu;
const AROUND = new Set(('нет а я мы ну вот все всё же лучше тогда давай давайте хочу хотим хотел хотела хотелось бы беру берём берем возьму возьмём возьмем выбираю выбрал выбрала '
  + 'выбрали мне нам нужен нужна нужно да ок окей пожалуйста плиз этот эту эта это его её ее он она оформляем оформите бронируем бронирую забронируйте можно на машину байк скутер '
  + 'мотоцикл авто именно только спасибо no i we want wanna would like take will ll d the a this that one it please pls yes yeah ok okay rather instead lets let s us me book go with '
  + 'then choose chose pick thanks for my is prefer actually').split(' '));

/**
 * Клиент назвал модель и больше ничего не спрашивает: «нет, я выбрала mgzs». Вопрос («а Forza 300 сколько?») и
 * сообщение, где есть что-то ещё, — не выбор: на него отвечает ИИ. null — это не выбор
 */
export function pickedModel(text, models) {
  const said = String(text || '').trim();
  // «Не хочу Forza», «not the ADV» — отказ, а не выбор: какую вместо неё, поймёт ИИ
  if (!said || said.length > 80 || /[?？]/u.test(said) || NOT.test(said)) return null;
  const hits = namedModels(said, models);
  if (hits.length !== 1) return null;
  const name = compact(hits[0]);
  const rest = (said.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || []).filter((w) => !AROUND.has(w) && !/^\d+$/.test(w)
    && !name.includes(compact(w)) && !modelsNamed(w, models).models.length);
  // «mgzs», «форза» — слово названия; одно незнакомое слово («нет, выбрала форзу красную») ещё не вопрос
  return rest.length <= 1 ? hits[0] : null;
}

/**
 * Клиент готов оформлять. Какую модель:
 *   1. ответил на её фото; 2. назвал её сам; 3. бот в последнем сообщении спросил про одну модель («Оформляем Tracer?»);
 *   4. модель, которую понял ИИ, если она есть среди названных ботом или разговор ни о какой другой не шёл;
 *   5. машина, о которой шёл разговор; иначе — спросить.
 * words — это просто согласие («да», «беру», «этот»): тогда важно, о чём бот говорил только что.
 * known — модели, из которых можно выбрать (свободные и показанные). Ответ: { model, why } или { ask: [модели] } или null
 */
export function chooseModel({ text = '', words = false, repliedTo = null, known = [], shown = [], botSaid = '', focus = null, aiModel = null, chosen = null } = {}) {
  const list = uniq([...known, ...shown]);
  const inList = (m) => list.find((x) => same(x, m)) || null;
  if (repliedTo) return { model: repliedTo, why: 'photo' };
  const named = pickedModel(text, list);
  if (named) return { model: named, why: 'named' };
  const ai = aiModel ? inList(aiModel) : null;
  if (!words) return ai || aiModel ? { model: ai || aiModel, why: 'ai' } : null;
  // «Да» при уже выбранной модели — согласие с ней
  if (ai && chosen && same(ai, chosen)) return { model: ai, why: 'chosen' };
  const said = namedModels(botSaid, list);
  if (said.length === 1) return { model: said[0], why: 'asked' };
  if (ai && said.some((m) => same(m, ai))) return said.length > 1 && !focus ? { ask: said } : { model: focus && said.some((m) => same(m, focus)) ? focus : ai, why: 'ai' };
  if (focus) return { model: focus, why: 'focus' };
  if (said.length > 1) return { ask: said };
  if (shown.length > 1) return { ask: uniq(shown) };
  return ai || aiModel ? { model: ai || aiModel, why: 'ai' } : null;
}
