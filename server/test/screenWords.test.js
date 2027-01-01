// 🌐 Пульт и диспетчер на трёх языках (решение владельца 01.01.2027): готовые тексты сервера переводит словарь портала по шаблонам,
// остальное — сервер, числа при этом измениться не могут.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jr-words-'));
process.env.DATA_DIR = dir;
process.env.ANTHROPIC_API_KEY = 'test';
process.env.TELEGRAM_BOT_TOKEN = '';

const { wordsFor, setScreenAi, mask, screenWordsRoute } = await import('../src/screenWords.js');
const { conditions } = await import('../src/apAlerts.js');
const { changeNote } = await import('../src/rentChange.js');
const { phrasesOf } = await import('../src/phrase.js');
const { forClient, forStaff, sameText } = await import('../src/pultTexts.js');

const CYR = /[а-яё]/i;
const NOW = Date.parse('2027-03-10T18:00:00+07:00');
const web = (f) => fs.readFileSync(new URL(`../../web/staff/${f}`, import.meta.url), 'utf8');

/** Экран портала на нужном языке: словарь, переводчик пульта и поддельная связь с сервером */
function screen(lang) {
  const sent = [], drawn = [];
  const box = { STAFF_LANG: lang, localStorage: { d: {}, getItem(k) { return this.d[k] ?? null; }, setItem(k, v) { this.d[k] = v; } }, setTimeout: (fn) => { box.later = fn; return 1; }, Intl, Date, Map, Set, console };
  box.window = box;
  vm.runInNewContext(web(`tr.${lang}.js`), box);
  const dict = (box.STAFF_TR || {})[lang];
  box.trRu = (ru, p) => { const s = dict[ru] ?? ru; return p ? s.replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : s; };
  vm.runInNewContext(web('pultwords.js'), box);
  const W = box.STAFF_PULT_WORDS;
  W.connect(async (url, { body }) => { sent.push(body); return { words: Object.fromEntries(body.texts.map((t) => [t, `<${t.length}>`])) }; }, () => drawn.push(1));
  return { W, sent, drawn, run: async () => { await box.later?.(); } };
}

test('тревоги и «По календарю» переводятся словарём на английский и тайский, без русских слов', async () => {
  const unit = (o) => ({ id: 1, plate: '7961', model: 'Honda ADV 350', type: 'scooter', status: 'free', group: 'ask', clash: [], segs: [], tax: null, repairLate: false, repairUntil: null, care: null, next: null, ...o });
  const rows = [
    unit({ plate: '7961', clash: [{ first: { k: 'r', a: -3, b: 2 }, second: { k: 'b', a: 2, b: 4, client: { name: 'Test Client' } } }], segs: [] }),
    unit({ plate: '7962', segs: [{ k: 'r', a: -9, b: -2 }], tax: { level: 'expired', days: -4, until: '2027-03-06' }, repairLate: true, repairUntil: -1 }),
    unit({ plate: '7963', segs: [{ k: 'b', a: -2, b: 5 }], tax: { level: 'soon', days: 9, until: '2027-03-19' }, care: { level: 'due', kmLeft: -1200, nextKm: 9000, daysLeft: null } }),
    unit({ plate: '7964', care: { level: 'soon', kmLeft: null, daysLeft: 6, nextDate: '2027-03-16' }, segs: [{ k: 'b', a: 1, b: 5 }] }),
    unit({ plate: '7965', next: 1 })
  ];
  const board = { returns: [{ plate: '7965', model: 'Honda ADV 350', level: 2, at: NOW - 2 * 86400000 }], pickups: [],
    requests: [{ say: 'here', level: 2, since: NOW - 600000, model: 'Honda ADV 350', plate: '7961', link: { request: 901 } }, { say: 'wait', level: 2, since: NOW - 3600000, model: 'Question', plate: '', link: { request: 902 } }] };
  const list = await conditions(NOW, { rows, board });
  for (const kind of ['clash', 'late', 'here', 'call', 'noreturn', 'noissue', 'tax', 'repair', 'service', 'ready']) assert.ok(list.some((e) => e.kind === kind), kind);
  const days = [{ day: '2027-03-10', ok: false, why: [{ kind: 'closed' }] }, { day: '2027-03-11', ok: false, why: [{ kind: 'out', plate: '7962', day: 3 }, { kind: 'late', plate: '7961', day: null }] },
    { day: '2027-03-12', ok: false, why: [{ kind: 'booked', plate: '7962', day: 4 }, { kind: 'fix', plate: '7961', day: null }, { kind: 'back', plate: '7963', day: null }] }];
  const car = { plate: '7961', model: 'Honda ADV 350', until: '2027-03-11', rent: true };
  const notes = [
    changeNote({ current: car, target: { plate: '7962', model: 'Yamaha XMAX', until: '2027-03-15' }, days, ok: [], asked: [], extra: { total: 900, days: 3 } }, 'ru', NOW),
    changeNote({ current: { ...car, rent: false }, target: null, days, ok: ['2027-03-13'], asked: ['2027-03-10'], extra: { total: -300, days: 2 } }, 'ru', NOW),
    changeNote({ current: car, target: null, days: [], ok: ['2027-03-13'], asked: [], extra: { total: 0, days: 2 } }, 'ru', NOW)
  ];
  const texts = [...list.flatMap((e) => [e.title, e.text]), ...notes, ...notes.map((n) => n.split(/Проверено по календарю:/)[1].trim())];
  for (const lang of ['en', 'th']) {
    const s = screen(lang);
    s.W.phrases(phrasesOf(texts));
    for (const t of texts) { const r = s.W.tr(t); assert.doesNotMatch(r, CYR, `${lang}: ${t} → ${r}`); assert.deepEqual([...r.matchAll(/\d{4}/g)].map(String).sort(), [...t.matchAll(/\d{4}/g)].map(String).sort(), t); }
    assert.equal(s.sent.length, 0);
  }
  const en = screen('en');
  en.W.phrases(phrasesOf(notes));
  assert.match(en.W.tr(notes[0]), /^Checked with the calendar: the client has Honda ADV 350 7961 until 11\.03, change to Yamaha XMAX 7962 until 15\.03; none of the next days fits yet; 10\.03 – office closed;/);
});

test('чего нет в словаре, экран просит у сервера один раз; имена, номера и знакомое не отправляет', async () => {
  const s = screen('en');
  const text = 'Клиент хочет поменять скутер и поехать на север';
  assert.equal(s.W.tr(text), text);
  s.W.tr(text); s.W.tr('Пётр Иванов'); s.W.tr('Honda ADV 350 7961'); s.W.tr('переписка (3)');
  await s.run();
  assert.deepEqual(s.sent.map((b) => [b.lang, [...b.texts]]), [['en', [text]]]);
  assert.equal(s.drawn.length, 1);
  assert.equal(s.W.tr(text), `<${text.length}>`);
  assert.equal(s.W.tr('переписка (3)'), 'chat (3)');
  assert.equal(s.W.tr('Пётр Иванов'), 'Пётр Иванов');
  // Чужие слова остаются как есть, перевод отдельно; на русском портале ничего не просим
  assert.equal(s.W.own('See you at 5'), '');
  const ru = screen('en'); ru.W.pick('ru', 'x', 'y');
  assert.equal(s.W.pick('en', 'Is it ready?', 'Готова?'), 'Is it ready?');
  assert.equal(s.W.pick(null, 'Ready now', 'Уже готова'), 'Ready now');
});

test('сервер: числа в перевод не идут, потерянное число не принимается, вторая просьба — из базы', async () => {
  assert.deepEqual(mask('Honda ADV 350 7961 до 01.01, 12 500 ฿ в 14:30'), ['Honda ADV {0} {1} до {2}, {3} {4} ฿ в {5}', ['350', '7961', '01.01', '12', '500', '14:30']]);
  const asked = [];
  setScreenAi(async ({ content, purpose }) => {
    assert.equal(purpose, 'chat_translate');
    const lines = [...content[0].text.matchAll(/<m i="(\d+)">([\s\S]*?)<\/m>/g)];
    asked.push(lines.map((l) => l[2]));
    return { result: { items: lines.map(([, i, t]) => ({ i: Number(i), text: t.includes('плохо') ? 'Bad without numbers' : t.replace(/Вернуть скутер/, 'Return the scooter').replace(/ до /, ' until ') })) } };
  });
  const a = await wordsFor(['Вернуть скутер 7961 до 12.03', 'плохо 5', 'English only'], 'en', null, NOW);
  assert.deepEqual(a, { 'Вернуть скутер 7961 до 12.03': 'Return the scooter 7961 until 12.03' });
  // Та же фраза с другими числами уже переведена
  const b = await wordsFor(['Вернуть скутер 7962 до 14.03'], 'en', null, NOW);
  assert.equal(b['Вернуть скутер 7962 до 14.03'], 'Return the scooter 7962 until 14.03');
  assert.equal(asked.length, 1);
  assert.deepEqual(await wordsFor(['Вернуть скутер 1 до 2'], 'ru', null, NOW), {});
  setScreenAi(async () => { throw Object.assign(new Error('x'), { code: 'overloaded' }); });
  assert.deepEqual(await wordsFor(['Совсем новая строка'], 'th', null, NOW), {});
  setScreenAi(null);
});

test('перевод экрана просят только владелец и админ', async () => {
  await assert.rejects(screenWordsRoute({ id: 1, role: 'manager' }, {}, {}), (e) => e.status === 403);
});

test('готовый вопрос виден на языке портала, а уходит на языке того, кому пишем', () => {
  const t = forClient('when_return', { car: 'Honda ADV 350 7961', name: 'Test', o: 1 }, 'en', '2027-03-10');
  for (const x of [t.ru, t.en, t.th]) { assert.ok(x); assert.ok(sameText(t, x)); }
  assert.equal(t.out, t.en);
  assert.equal(sameText(t, 'своими словами'), false);
  const s = forStaff('returned', { car: 'Honda ADV 350 7961' }, 'th', '2027-03-10');
  assert.equal(s.out, s.th);
  assert.doesNotMatch(s.en, CYR);
});
