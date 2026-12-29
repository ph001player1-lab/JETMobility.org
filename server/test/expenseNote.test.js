// Пояснение к расходу (решение владельца 29.12): «Что произошло» с первого шага «＋ Операции» попадает в расход,
// личный расход без «За что» не сохраняется, старым расходам пояснение возвращено, вопрос бухгалтеру снят. Данные выдуманные.
import { test, after } from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
const calls = [];
let down = 0;   // сколько раз WhatsApp ещё не готов удалять
const stub = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    calls.push({ url: rq.url, ...JSON.parse(raw || '{}') });
    const bad = rq.url === '/delete' && down-- > 0;
    rs.writeHead(bad ? 503 : 200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify(bad ? { error: 'not_connected' } : { id: `w${calls.length}`, ok: true }));
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;
delete process.env.ANTHROPIC_API_KEY;
after(() => stub.close());

const db = await import('../src/db.js');
const { joinNote, noteSays } = await import('../src/expenseNote.js');
const ops = await import('../src/operations.js');
const reg = await import('../src/opsRegistry.js');
const { returnExpenseNotes735, withdrawCostAsk188 } = await import('../src/oneOffFixes.js');
db.setSetting('wabot_settings', JSON.stringify({ financeGroup: '222@g.us' }));

const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const now = () => new Date().toISOString();
const req = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
const res = () => ({ status: 0, body: null, headersSent: false, setHeader() {}, writeHead(s) { this.status = s; return this; }, end(b) { this.body = b ? JSON.parse(String(b)) : null; } });
const draft = (note) => Number(run("INSERT INTO op_drafts (staff_email, hint, note, status, created_at, updated_at) VALUES (?, 'expense', ?, 'open', ?, ?)", boss.email, note, now(), now()).lastInsertRowid);
let sum = 1000;
/** Провести расход из черновика; note — что написано на первом шаге, sent — что пришло вместе с сохранением */
async function spend(note, expense, sent) {
  const id = draft(note);
  const r = res();
  await ops.opDraftApply(boss, req({ id, form: { kind: 'expense', expense: { amount: String(++sum), method: 'cash', ...expense } }, ...(sent === undefined ? {} : { note: sent }) }), r);
  assert.equal(r.status, 200);
  return db.raw.prepare('SELECT * FROM expenses WHERE op_id = ?').get(id);
}

test('два пояснения — в одно, без повторов', () => {
  assert.equal(joinNote('', 'cash=5000+taxi=300'), 'cash=5000+taxi=300');
  assert.equal(joinNote('билет', ''), 'билет');
  assert.equal(joinNote('Refund from booking', 'transferred to the company account'), 'Refund from booking · transferred to the company account');
  assert.equal(joinNote('Билет на паром', 'билет  на паром, 2 человека'), 'билет на паром, 2 человека', 'короткое есть в длинном');
  assert.equal(joinNote('Билет на паром, 2 человека', 'Билет на паром'), 'Билет на паром, 2 человека');
  assert.equal(joinNote('ค่าตั๋วเรือ', 'ค่าตั๋วเรือ'), 'ค่าตั๋วเรือ');
  assert.equal(joinNote('а'.repeat(200), 'б'.repeat(200)).length, 300);
});

test('что считается пояснением: опечатки, русский, английский, тайский', () => {
  for (const ok of ['наличные Алексею', 'cash for Alexey', 'ferry ticket', 'Билет на паром', 'cash=5000+tax+taxi=300', 'ค่าตั๋วเรือ', 'เงินสดให้คุณอเล็กเซย์', 'ремонт дома']) assert.equal(noteSays(ok), true, ok);
  for (const no of ['', '  ', '-', '...', '123', 'ok', 'личные', 'Личное', 'личный расход', 'personal', 'Personnal expence', "Aleksey's personal", 'личные Алексея', 'ค่าใช้จ่ายส่วนตัว', null]) assert.equal(noteSays(no), false, String(no));
});

test('«Что произошло» с первого шага доходит до расхода и до группы', async () => {
  const a = await spend('cash=5000+taxi=300', { category: 'personal' });
  assert.equal(a.note, 'cash=5000+taxi=300');
  assert.match(calls.filter((c) => c.url === '/send').at(-1).text, /cash=5000\+taxi=300/);
  const b = await spend('paid from the company account', { category: 'office', note: 'Social security' });
  assert.equal(b.note, 'Social security · paid from the company account');
  // Дописали в последнюю секунду: текст приходит вместе с сохранением и остаётся в карточке операции
  const c = await spend('', { category: 'personal' }, 'билет на паром');
  assert.equal(c.note, 'билет на паром');
  assert.equal(db.raw.prepare('SELECT note FROM op_drafts WHERE id = ?').get(c.op_id).note, 'билет на паром');
  // Остальным статьям пояснение по-прежнему не обязательно
  assert.equal((await spend('', { category: 'fuel' })).note, null);
});

test('личный расход без «За что» не сохраняется, черновик остаётся открытым', async () => {
  for (const note of ['', 'личные', "Aleksey's personal"]) {
    const id = draft(note);
    await assert.rejects(ops.opDraftApply(boss, req({ id, form: { kind: 'expense', expense: { amount: String(++sum), method: 'cash', category: 'personal' } } }), res()), /note_required/);
    assert.equal(db.raw.prepare('SELECT status FROM op_drafts WHERE id = ?').get(id).status, 'open');
    assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM expenses WHERE op_id = ?').get(id).n, 0);
  }
});

test('правка: в «Личные» без пояснения не перевести; старую запись без пояснения можно поправить', async () => {
  const x = await spend('', { category: 'other', note: '' });
  const edit = (changes) => reg.opsEdit(boss, req({ id: `op${x.op_id}`, changes }), res());
  const saved = () => db.raw.prepare('SELECT category, note, amount FROM expenses WHERE id = ?').get(x.id);
  await assert.rejects(edit({ category: 'personal' }), /note_required/);
  await edit({ category: 'personal', note: 'ремонт дома' });
  assert.equal(saved().note, 'ремонт дома');
  await assert.rejects(edit({ note: '' }), /note_required/);
  run('UPDATE expenses SET note = NULL WHERE id = ?', x.id);
  await edit({ amount: '777', note: '' });
  assert.deepEqual({ ...saved() }, { category: 'personal', note: null, amount: 777 });
});

test('старым расходам пояснение возвращено один раз, чужие тексты и суммы не тронуты', () => {
  const old = (note, own, deleted = null) => Number(run(`INSERT INTO expenses (date, amount, currency, thb, category, method, note, created_at, op_id, deleted_at)
    VALUES ('2026-12-20', 500, 'THB', 500, 'personal', 'cash', ?, ?, ?, ?)`, own, now(), draft(note), deleted).lastInsertRowid);
  const lost = old('cash=400+taxi=100', null);
  const has = old('другой текст', 'свой текст');
  const none = old('', null);
  const gone = old('удалён', null, now());
  returnExpenseNotes735();
  const note = (id) => db.raw.prepare('SELECT note, thb FROM expenses WHERE id = ?').get(id);
  assert.deepEqual({ ...note(lost) }, { note: 'cash=400+taxi=100', thb: 500 });
  assert.equal(note(has).note, 'свой текст');
  assert.equal(note(none).note, null);
  assert.equal(note(gone).note, null);
  run('UPDATE expenses SET note = NULL WHERE id = ?', lost);
  returnExpenseNotes735();
  assert.equal(note(lost).note, null, 'второй раз не заполняем');
});

const FLAG = 'fix:withdraw-cost-188-736';
const ask = (state, data = {}, answer = null) => {
  run("DELETE FROM analyst_questions WHERE key = 'cost:188'");
  run('DELETE FROM settings WHERE key = ?', FLAG);
  calls.length = 0;
  run("INSERT INTO analyst_questions (at, key, deal, question, state, asked_at, sent_id, answer, data) VALUES (?, 'cost:188', 'cost:188', 'q', ?, ?, ?, ?, ?)",
    now(), state, now(), state === 'queued' ? null : 'm1', answer, JSON.stringify({ kind: 'cost', fin: true, ...data }));
};
const state = () => db.raw.prepare("SELECT state FROM analyst_questions WHERE key = 'cost:188'").get().state;
const deleted = () => calls.filter((c) => c.url === '/delete').map((c) => [c.to, c.id]);

test('вопрос снят: сообщение и напоминание удалены из группы, второй раз не удаляем', async () => {
  ask('asked', { pingIds: ['m2'] });
  await withdrawCostAsk188();
  assert.equal(state(), 'gone');
  assert.deepEqual(deleted(), [['222@g.us', 'm1'], ['222@g.us', 'm2']]);
  await withdrawCostAsk188();
  assert.equal(deleted().length, 2);
});

test('вопрос ещё не ушёл — просто закрыт; уже ответили — не трогаем', async () => {
  ask('queued');
  await withdrawCostAsk188();
  assert.equal(state(), 'gone');
  assert.deepEqual(deleted(), []);
  ask('answered', {}, '2');
  await withdrawCostAsk188();
  assert.equal(state(), 'answered');
  ask('asked', { answers: [{ text: 'รถของบริษัท' }] });
  await withdrawCostAsk188();
  assert.equal(state(), 'asked');
  assert.deepEqual(deleted(), []);
});

test('WhatsApp ещё не подключился — удаление повторяем, а после перезапуска продолжаем', async () => {
  ask('asked');
  down = 1;
  await withdrawCostAsk188({ wait: 20 });
  assert.equal(state(), 'gone', 'напоминаний уже не будет');
  assert.match(db.getSetting(FLAG), /^closed/);
  for (let i = 0; i < 50 && !String(db.getSetting(FLAG)).startsWith('done'); i++) await new Promise((ok) => setTimeout(ok, 20));
  assert.match(db.getSetting(FLAG), /^done .*deleted/);
  ask('asked');
  down = 1;
  await withdrawCostAsk188({ wait: 1e6 });
  assert.match(db.getSetting(FLAG), /^closed/);
  await withdrawCostAsk188();
  assert.match(db.getSetting(FLAG), /^done .*deleted/);
});

// Окно «＋ Операция» перерисовывается при каждом нажатии. Текст, набранный меньше чем секунду назад, раньше стирался:
// нажали «Вручную» сразу после ввода — пояснения нет, и правило про номер машины не сработало (найдено 29.12)
test('окно операции: набранный текст не теряется, какую бы кнопку ни нажали', () => {
  const op = fs.readFileSync(new URL('../../web/staff/op.js', import.meta.url), 'utf8');
  const body = (head) => op.slice(op.indexOf(head), op.indexOf('\n    }', op.indexOf(head)));
  assert.match(op, /<textarea [^>]*data-op-note[^>]*>\$\{esc\(st\.note \?\? d\?\.note \?\? ''\)\}<\/textarea>/, 'перерисовка показывает набранное');
  assert.match(op, /matches\('\[data-op-note\]'\)\) \{\s*st\.note = el\.value;/, 'каждая буква запоминается сразу');
  assert.match(body('async function act('), /flushNote\(\)[\s\S]*await fn\(\)/, 'сначала сохранить текст, потом действие');
  assert.match(body('async function dropIfEmpty('), /flushNote\(\)/, 'закрыли окно — текст тоже сохранён');
  assert.equal(op.split("api('/op/draft/apply'").length, 2, 'проведение — одной дорогой: и после «такая операция уже есть» вопрос о машине открывает поле');
  assert.equal(op.split('st.draft = null').length, 2, 'черновик закрывают только через noDraft: вместе с набранным текстом');
});
