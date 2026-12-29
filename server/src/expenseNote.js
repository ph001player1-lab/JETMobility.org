/**
 * ============================================================================
 * Пояснение к расходу (решение владельца 29.12)
 * ============================================================================
 * Сотрудник пишет, за что заплатил, в одном из двух мест: «Что произошло» на первом шаге «＋ Операции» или «За что»
 * в самом расходе. Раньше первое оставалось в черновике, и в «Финансах» расход был без пояснения.
 *
 * - `joinNote` — в расход попадает и то, и другое, без повторов;
 * - `noteSays` — пояснение что-то объясняет. «Личные», «расход», «-», «123» — нет: это видно и по статье;
 * - `needsNote` — статья, которую без пояснения не сохраняем. Сейчас это только личные расходы.
 * ============================================================================
 */
const clean = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
const plain = (v) => clean(v).toLowerCase().replace(/ё/g, 'е');
const words = (v) => plain(v).match(/[\p{L}\p{M}\p{N}]+/gu) || [];

// Слова, которые ничего не добавляют к статье «Личные»: сама статья, чьи они, предлоги (русский, английский, тайский)
const EMPTY = /^(?:личн\p{L}*|персональн\p{L}*|расход\p{L}*|трат\p{L}*|алексе\p{L}*|владел\p{L}*|на|для|за|от|и|pers[oa]n{1,2}al\p{L}*|private|expen[sc]e\p{L}*|al[ei](?:x|ks)\p{L}*|owner\p{L}*|s|for|of|the|his|by|and|ok|ок)$/u;
const EMPTY_TH = /ค่าใช้จ่าย|ส่วนตัว|เจ้าของ|ของ|คุณ/g;

export const needsNote = (category) => category === 'personal';

/** Пояснение объясняет, за что заплатили: хотя бы одно слово от трёх букв, кроме «личные», «расход» и имени */
export function noteSays(note) {
  const rest = words(plain(note).replace(EMPTY_TH, ' ')).filter((w) => !EMPTY.test(w));
  return rest.join('').replace(/\p{N}/gu, '').length >= 3;
}

/** «За что» и «Что произошло» — в одно пояснение. Одно целиком есть в другом — остаётся более полное */
export function joinNote(own, step, max = 300) {
  const a = clean(own);
  const b = clean(step);
  if (!a || !b) return (a || b).slice(0, max);
  const inside = (x, y) => { const has = new Set(words(y)); const list = words(x); return !list.length || list.every((w) => has.has(w)); };
  if (inside(b, a)) return a.slice(0, max);
  if (inside(a, b)) return b.slice(0, max);
  return `${a} · ${b}`.slice(0, max);
}
