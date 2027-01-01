/**
 * 🌐 Фразы с подстановками для экрана на трёх языках (карточка на пульте, 01.01.2027). Сервер говорит по-русски, а портал
 * переводит по словарю — но «предоплата 5 000 ฿» в словарь не занести. L`предоплата ${x}` возвращает обычную строку и
 * запоминает её шаблон «предоплата {0}»; phrasesOf(ответ) отдаёт экрану шаблоны только тех строк, что есть в ответе.
 */
const MAX = 6000;
const said = new Map();

export function L(parts, ...vars) {
  const join = (f) => parts.reduce((s, p, i) => s + p + (i < vars.length ? f(vars[i], i) : ''), '');
  const text = join((v) => v);
  if (vars.length) {
    if (said.size >= MAX) said.clear();
    said.set(text, [join((v, i) => `{${i}}`), vars.map((v) => String(v ?? ''))]);
  }
  return text;
}

/** Несколько фраз подряд: экран переводит каждую отдельно */
export const J = (list, sep = ' ') => { const all = list.filter(Boolean); return all.length ? all.reduce((a, b) => L`${a}${sep}${b}`) : ''; };

/** { 'предоплата 5 000 ฿': ['предоплата {0}', ['5 000 ฿']] } — для всех строк ответа, вместе с вложенными */
export function phrasesOf(view) {
  const out = {};
  const see = (s) => {
    for (const x of new Set([s, ...s.split(', ')])) {
      const p = x in out ? null : said.get(x);
      if (p) { out[x] = p; p[1].forEach(see); }
    }
  };
  const walk = (v) => { if (typeof v === 'string') see(v); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  walk(view);
  return out;
}
