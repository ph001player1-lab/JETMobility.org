// 🔎 Аналитик — вывод по вопросу (вариант 2): «Почему» по правилам и источникам, ИИ ссылается только на факты,
// не согласен — «сомневаюсь», без ИИ — по правилам, кэш, «Проверь ещё» (заметка, глубже, вопрос в группе),
// ответ в группе — новый факт, причина «Нет, по-другому». Данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Бот WhatsApp — заглушка: запоминаем, что ушло в группу
const sent = [];
let wid = 0;
const wabot = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    const id = `wr${++wid}`;
    if (rq.url === '/send') sent.push({ ...JSON.parse(raw || '{}'), id });
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify({ id }));
  });
});
// Заглушка Claude: ответ задаём в тесте
const aiCalls = [];
let aiReply = null;
const claude = http.createServer((rq, rs) => {
  const parts = [];
  rq.on('data', (c) => parts.push(c));
  rq.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    aiCalls.push(body);
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify({ id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify(aiReply) }], usage: { input_tokens: 400, output_tokens: 80 } }));
  });
});
await new Promise((ok) => wabot.listen(0, '127.0.0.1', ok));
await new Promise((ok) => claude.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${wabot.address().port}`;
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${claude.address().port}`;
process.env.ANTHROPIC_API_KEY = 'key-test';
delete process.env.ANTHROPIC_API_KEY_ANALYST;
after(() => { wabot.close(); claude.closeAllConnections(); claude.close(); });

const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const ar = await import('../src/analystReason.js');
const aq = await import('../src/analystQuestions.js');
const an = await import('../src/analyst.js');
const { todayIso } = await import('../src/dates.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));
const admin = { email: 'admin305@test.dev', name: 'Test Admin', role: 'admin' };
const NOON = Date.parse(`${todayIso()}T12:00:00+07:00`);

/** Вопрос «какой VIN верный»: договор против Автопроката */
function fieldHyp(plate = '9801') {
  const data = { plate, model: 'Test Bike', vehicleId: 999, field: 'vin',
    values: [{ value: 'VINAAA111', from: 'contract:5' }, { value: 'VINBBB222', from: 'ws' }], best: 'VINAAA111' };
  const info = db.raw.prepare(`INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence, state)
    VALUES (?, ?, 'field_contract', 'field', ?, ?, 80, 'open')`).run(new Date().toISOString(), `field:${plate}:vin`, `vehicle:${plate}`, JSON.stringify(data));
  return Number(info.lastInsertRowid);
}
const AI_OK = { pick: 'VINAAA111', agree: true, summary: 'The contract VIN is most likely right',
  why: [{ fact: 'F1', text: 'The contract has VINAAA111' }], against: [{ fact: 'F2', text: 'Avtoprokat has another VIN' }],
  alt: { pick: 'VINBBB222', text: 'If the contract has a typo' }, confirm: 'A photo of the VIN plate', doubt: '' };

test('по правилам: «Почему» — рабочая группа выше портала, «Против» — Автопрокат, другой вариант с процентом', () => {
  const h = { kind: 'status', rule: 'status_group', confidence: 80, data: { plate: '9801', portalStatus: 'rent', wsStatus: 'free', best: 'portal' } };
  const facts = [
    { id: 'F1', src: 'portal', k: 'status', status: 'rent' },
    { id: 'F2', src: 'ws', k: 'status', status: 'free' },
    { id: 'F3', src: 'group', k: 'msg', text: 'RENT Test Bike #9801', pinned: true }
  ];
  const r = ar.ruleReason(h, facts, ar.optionsOf(h));
  assert.equal(r.by, 'rules');
  assert.equal(r.pick, 'portal');
  assert.equal(r.pct, 80);
  assert.deepEqual(r.why.map((x) => x.fact), ['F3', 'F1'], 'группа — первой');
  assert.deepEqual(r.against.map((x) => x.fact), ['F2']);
  assert.deepEqual(r.alt, { pick: 'ws', pct: 20 });
});

test('ответ ИИ: строки без факта не показываем, телефоны закрыты, не согласен — «сомневаюсь», ответ остаётся по правилу', () => {
  const h = { kind: 'status', rule: 'status_group', confidence: 80, data: { plate: '9801', portalStatus: 'rent', wsStatus: 'free', best: 'portal' } };
  const facts = [{ id: 'F1', src: 'portal', k: 'status', status: 'rent' }, { id: 'F2', src: 'ws', k: 'status', status: 'free' },
    { id: 'F3', src: 'group', k: 'msg', text: 'RENT Test Bike #9801' }];
  const opts = ar.optionsOf(h);
  const rule = ar.ruleReason(h, facts, opts);
  const empty = { pick: 'portal', agree: true, summary: 'x', why: [{ fact: 'F9', text: 'made up' }], against: [], alt: { pick: '', text: '' }, confirm: '', doubt: '' };
  assert.equal(ar.checkAi(empty, facts, opts, rule), null, 'нет ни одной строки с фактом — вывод по правилам');
  const out = ar.checkAi({ pick: 'ws', agree: false, summary: 'Call +66 81 234 5678 to check',
    why: [{ fact: 'F3', text: 'The report says rent' }, { fact: 'F7', text: 'invented' }], against: [{ fact: 'F2', text: 'Avtoprokat says free' }],
    alt: { pick: 'ws', text: 'Maybe returned today' }, confirm: 'A return report', doubt: 'Avtoprokat changed today' }, facts, opts, rule);
  assert.equal(out.by, 'ai');
  assert.equal(out.pick, 'portal', 'вывод — ответ правила');
  assert.equal(out.pct, 80);
  assert.deepEqual(out.why.map((x) => x.fact), ['F3'], 'строка без факта убрана');
  assert.equal(out.doubt, 'Avtoprokat changed today');
  assert.equal(out.aiPick, 'ws');
  assert.equal(out.alt.pick, 'ws');
  assert.match(out.text, /\[phone\]/);
  assert.doesNotMatch(out.text, /234/);
});

test('вывод ИИ по вопросу: факты с источниками, кэш без нового запроса, телефон в заметке закрыт', async () => {
  aiReply = AI_OK;
  const id = fieldHyp('9802');
  const before = aiCalls.length;
  const x = await ar.explainHypothesis(id, 'ru');
  assert.equal(aiCalls.length, before + 1);
  assert.equal(x.reason.by, 'ai');
  assert.equal(x.reason.pick, 'VINAAA111');
  assert.equal(x.reason.alt.pick, 'VINBBB222');
  assert.ok(x.facts.find((f) => f.id === 'F1' && f.src === 'doc' && f.value === 'VINAAA111'));
  assert.ok(x.facts.find((f) => f.id === 'F2' && f.src === 'ws'));
  assert.ok(x.options.includes('none'));
  const asked = JSON.stringify(aiCalls.at(-1));
  assert.match(asked, /Russian/, 'вывод — на языке портала');
  await ar.explainHypothesis(id, 'ru');
  assert.equal(aiCalls.length, before + 1, 'тот же набор фактов — из кэша');
  // «Проверь ещё → своими словами»: заметка — новый факт, вывод пересчитан
  const out = await ar.checkMore(id, 'note', { text: 'Saw the plate, call +66 81 234 5678', lang: 'ru', staff: admin });
  assert.equal(aiCalls.length, before + 2);
  assert.equal(out.checked.how, 'note');
  assert.equal(out.checked.changed, false);
  const note = out.facts.find((f) => f.k === 'note');
  assert.equal(note.src, 'note');
  assert.match(note.text, /\[phone\]/);
  await assert.rejects(ar.checkMore(id, 'note', { text: '  ', staff: admin }), { code: 'empty' });
  await assert.rejects(ar.checkMore(id, 'maybe', { staff: admin }), { code: 'bad_how' });
  // Глубже
  const deep = await ar.checkMore(id, 'deep', { lang: 'ru', staff: admin });
  assert.equal(deep.deep, true);
  assert.equal(deep.checked.how, 'deep');
});

test('ИИ недоступен — вывод по правилам с пометкой; ИИ не согласен — «сомневаюсь»', async () => {
  const key = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    const id = fieldHyp('9803');
    const x = await ar.explainHypothesis(id, 'en');
    assert.equal(x.reason.by, 'rules');
    assert.equal(x.reason.aiError, 'ai_no_key');
    assert.equal(x.reason.pick, 'VINAAA111');
    assert.deepEqual(x.reason.why.map((w) => w.fact), ['F1']);
    assert.deepEqual(x.reason.against.map((w) => w.fact), ['F2']);
    // Ключ вернули — тот же вопрос пересчитывается с ИИ (вывод «по правилам» не застревает)
    process.env.ANTHROPIC_API_KEY = key;
    aiReply = AI_OK;
    const again = await ar.explainHypothesis(id, 'en');
    assert.equal(again.reason.by, 'ai');
  } finally {
    process.env.ANTHROPIC_API_KEY = key;
  }
  aiReply = { ...AI_OK, pick: 'VINBBB222', agree: false, doubt: 'Avtoprokat was updated later than the contract' };
  const id2 = fieldHyp('9804');
  const y = await ar.explainHypothesis(id2, 'en');
  assert.equal(y.reason.pick, 'VINAAA111', 'Аналитик сам ничего не меняет — решает человек');
  assert.equal(y.reason.aiPick, 'VINBBB222');
  assert.match(y.reason.doubt, /later/);
});

test('«Проверь ещё → спросить в группе»: вопрос без телефонов, один на вопрос; ответ в группе — новый факт', async () => {
  aiReply = AI_OK;
  db.raw.prepare('DELETE FROM analyst_questions').run();
  db.setSetting('analyst.q_last', '');
  db.setSetting('analyst.dry', '0');
  const id = fieldHyp('9805');
  const out = await ar.checkMore(id, 'group', { lang: 'ru', staff: admin });
  assert.equal(out.queued.state, 'queued');
  assert.equal(out.asked.state, 'queued');
  const again = await ar.checkMore(id, 'group', { lang: 'ru', staff: admin });
  assert.equal(again.queued.already, true, 'второй вопрос не ставим');
  const text = aq.hypQuestionText({ kind: 'field', data: { plate: '9805', model: 'Test Bike', field: 'vin', values: [{ value: 'VINAAA111' }, { value: 'VINBBB222' }] } });
  assert.match(text, /Test Bike #9805: which VIN number is right — VINAAA111 or VINBBB222\?/);
  await aq.scanQuestions(NOON);
  assert.equal(sent.length, 1, 'вопрос ушёл в группу');
  assert.equal(sent[0].to, '111@g.us');
  assert.match(sent[0].text, /^🔎 Test Bike #9805/);
  assert.doesNotMatch(sent[0].text, /\+?\d{9,}/);
  // Ответ ответом на вопрос бота
  journal.storeMessage({ id: 'T305r_1', source: 'live', ts: new Date(NOON + 5 * 60e3).toISOString(), author: '66800000041', authorName: 'Test Writer',
    text: 'The plate says VINAAA111', mediaCount: 0, quotedId: sent[0].id });
  await aq.scanQuestions(NOON + 6 * 60e3);
  const row = db.raw.prepare("SELECT * FROM analyst_questions WHERE deal = ?").get(`hyp:${id}`);
  assert.equal(row.state, 'answered');
  const ex = JSON.parse(db.raw.prepare('SELECT explain FROM analyst_hypotheses WHERE id = ?').get(id).explain);
  assert.equal(ex.notes.at(-1).src, 'answer');
  assert.match(ex.notes.at(-1).text, /VINAAA111/);
  const x = await ar.explainHypothesis(id, 'ru');
  assert.ok(x.facts.some((f) => f.src === 'answer' && /VINAAA111/.test(f.text)), 'ответ — факт в выводе');
  assert.equal(x.checked.how, 'group');
});

test('«Нет, по-другому»: причина сохраняется у решения и видна в «Решённых»', async () => {
  const id = fieldHyp('9806');
  await an.decideHypothesis(id, 'none', { ...admin, role: 'admin' }, 'Видел сам, по-другому: \n VIN на раме другой');
  const row = db.raw.prepare('SELECT state, answer, reason FROM analyst_hypotheses WHERE id = ?').get(id);
  assert.equal(row.state, 'no');
  assert.equal(row.answer, 'none');
  assert.equal(row.reason, 'Видел сам, по-другому: VIN на раме другой');
  await assert.rejects(ar.checkMore(id, 'deep', { staff: admin }), { code: 'already_decided' });
});
