/*
 * 🌐 Язык пульта: один переводчик для экрана, карточки и диспетчера (владелец 01.01.2027: «на всех трёх языках»).
 * Порядок: словарь портала → шаблон сервера «предоплата {0}» (server/src/phrase.js) → даты → память переводов. Чего нет нигде,
 * уходит пачкой на сервер (POST /pult/words), экран перерисовывается сам. Имена людей не трогаем.
 */
(function () {
  'use strict';

  const CYR = /[а-яё]/i;
  // Имя: до четырёх слов с большой буквы. «Дмитрий Орлов» — да, «Клиент ждёт» — нет
  const NAME = /^[А-ЯЁ][а-яё'’-]+(?: [А-ЯЁ][а-яё'’.-]*){1,3}$/;
  const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  const DATES = new RegExp(`(\\d{1,2}) (${MONTHS.join('|')})(?![а-яё])`, 'g');
  const KEEP = 500, AGAIN_MS = 5 * 60000, WAIT_MS = 250, PACK = 50;
  const lang = () => window.STAFF_LANG;
  const date = (m, n, name) => new Intl.DateTimeFormat(lang() === 'th' ? 'th-TH-u-ca-gregory' : 'en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(Date.UTC(2028, MONTHS.indexOf(name), Number(n)));

  let phrases = {}, words = {}, of = '', api = null, timer = 0;
  const queue = new Set(), tried = new Map(), screens = new Set();
  const key = () => `jm_pult_words_${lang()}`;
  function ready() {
    if (of === lang()) return;
    of = lang();
    queue.clear(); tried.clear();
    try { words = JSON.parse(localStorage.getItem(key())) || {}; } catch { words = {}; }
  }
  function store() {
    const all = Object.entries(words);
    if (all.length > KEEP) words = Object.fromEntries(all.slice(-KEEP));
    try { localStorage.setItem(key(), JSON.stringify(words)); } catch { /* память браузера закрыта: переведём ещё раз */ }
  }

  /** Перевод строки или null: пока не знаем */
  function find(s) {
    if (!CYR.test(s)) return s;
    const plain = window.trRu(s);
    if (plain !== s) return plain;
    const p = phrases[s];
    if (p) {
      const form = CYR.test(p[0]) ? window.trRu(p[0]) : p[0];
      if (form !== p[0] || !CYR.test(p[0])) return form.replace(/\{(\d+)\}/g, (m, i) => (i in p[1] ? part(p[1][i]) : m));
    }
    if (words[s]) return words[s];
    // «Вопрос: Htat», «Два клиента на одну технику: Honda 7032» — начало из словаря, остальное по частям
    const head = s.match(/^([^:\n]{2,80}): ([^\n]+)$/);
    if (head) { const word = window.trRu(head[1]); if (word !== head[1]) return `${word}: ${part(head[2])}`; }
    // «переписка (3)», «Ждут менеджера: 2» — слово из словаря с числом
    const m = s.match(/^(.+?)( \(\d+\)|: \d+)$/);
    if (m) { const word = window.trRu(m[1]); if (word !== m[1]) return word + m[2]; }
    const dated = s.replace(DATES, date);
    if (!CYR.test(dated)) return dated;
    for (const by of [', ', ' · ']) if (s.includes(by)) { const all = s.split(by).map((x) => (NAME.test(x) ? x : find(x))); if (all.every((x) => x !== null)) return all.join(by); }
    return NAME.test(s) ? s : null;
  }
  /** Значение внутри фразы: слово с большой буквы без перевода — имя, остальное переводим */
  const part = (v) => { const s = String(v ?? ''); const got = find(s); return got !== null ? got : /^[А-ЯЁ][а-яё'’-]+$/.test(s) ? s : later(s); };
  function later(s) {
    if (api && !(tried.get(s) > Date.now())) { queue.add(s); if (!timer) timer = setTimeout(send, WAIT_MS); }
    return s.replace(DATES, date);
  }
  async function send() {
    timer = 0;
    const mine = of;
    const texts = [...queue].slice(0, PACK);
    texts.forEach((t) => { queue.delete(t); tried.set(t, Date.now() + AGAIN_MS); });
    if (!texts.length) return;
    try {
      const got = (await api('/pult/words', { body: { lang: mine, texts } })).words || {};
      if (mine === of && Object.keys(got).length) { Object.assign(words, got); store(); screens.forEach((fn) => { try { fn(); } catch { /* экран уже закрыт */ } }); }
    } catch { /* нет связи — покажем исходный текст и попробуем позже */ }
    if (queue.size && !timer) timer = setTimeout(send, WAIT_MS);
  }

  window.STAFF_PULT_WORDS = {
    tr(text, vars) {
      const s = String(text ?? '');
      if (vars || lang() === 'ru' || !CYR.test(s)) return window.trRu(s, vars);
      ready();
      const got = find(s);
      return got === null ? later(s) : got;
    },
    /** Чужие слова (клиент, сотрудник): перевод, если он нужен и уже есть, иначе пусто */
    own(text) { const s = String(text ?? ''); const t = this.tr(s); return t === s || lang() === 'ru' ? '' : t; },
    /** Текст, который есть на языке адресата и по-русски: на языке экрана — без перевода, иначе переводим русский */
    pick(inLang, text, ru) {
      const own = String(text || '');
      if (lang() === 'ru') return ru || own;
      const here = inLang === lang() || (/[\u0e00-\u0e7f]/.test(own) ? 'th' : CYR.test(own) ? 'ru' : 'en') === lang();
      return this.tr(here || !ru ? own || ru : ru);
    },
    phrases(more) { if (more) phrases = Object.keys(phrases).length > 4000 ? { ...more } : { ...phrases, ...more }; },
    connect(call, redraw) { api = call; if (redraw) screens.add(redraw); }
  };
})();
