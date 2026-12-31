// Кнопка портала зовёт помощника (ctx.openFile), а раздел его не получил — на экране «ничего не происходит».
// Случай 31.12: «Скачать Excel» в кабинете инвестора. Сверяем: всё, что раздел берёт из ctx, staff.js ему передаёт
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const DIR = new URL('../../web/staff/', import.meta.url);
const read = (name) => fs.readFileSync(new URL(name, DIR), 'utf8');

/** Кусок с этой строки до закрывающей скобки на том же отступе — так отформатирован весь портал */
function piece(lines, at, close) {
  const pad = /^\s*/.exec(lines[at])[0];
  if (lines[at].trimEnd().endsWith(close)) return lines[at];
  const end = lines.findIndex((l, i) => i > at && l.startsWith(pad + close));
  return end < 0 ? null : lines.slice(at, end + 1).join('\n');
}

/** Чего разделу не хватает: зовёт ctx.x без проверки «есть ли», а в вызове create({…}) такого имени нет */
function missing(given, code) {
  const used = new Set([...code.matchAll(/(?<![\w$.])ctx\.([A-Za-z_$][\w$]*)/g)].map((x) => x[1]));
  return [...used].filter((k) => !new RegExp(`(?<![\\w$.])${k}\\s*[:,(\\n}]`).test(given) && !new RegExp(`ctx\\.${k}\\s*(?:\\?|&&|\\|\\|)`).test(code));
}

test('Разделы портала получают всех помощников, которых зовут', () => {
  const modules = new Map();
  for (const file of fs.readdirSync(DIR).filter((f) => f.endsWith('.js'))) {
    const src = read(file);
    for (const m of src.matchAll(/window\.(STAFF_\w+)\s*=/g)) modules.set(m[1], { file, lines: src.split('\n') });
  }
  const staff = read('staff.js').split('\n');
  const lost = [];
  let checked = 0;
  staff.forEach((line, i) => {
    const call = /window\.(STAFF_\w+)\.(\w+)\(\{/.exec(line);
    const mod = call && modules.get(call[1]);
    const given = mod && piece(staff, i, '})');
    if (!given || given.includes('...')) return;
    const start = mod.lines.findIndex((l) => new RegExp(`function ${call[2]}\\(ctx\\) \\{`).test(l));
    const code = start >= 0 && piece(mod.lines, start, '}');
    if (!code) return;
    checked += 1;
    lost.push(...missing(given, code).map((k) => `${mod.file}: ctx.${k}`));
  });
  assert.deepEqual(lost, [], 'staff.js этого разделу не передаёт — кнопка ничего не сделает');
  assert.ok(checked >= 20, `проверено разделов: ${checked}`);
});

test('Проверка видит пропущенного помощника и не ругается на необязательного', () => {
  assert.deepEqual(missing('window.X.create({\n  api, esc,\n  rerender: () => 1\n})', 'ctx.api(); ctx.esc(1); ctx.rerender(); ctx.openFile(2); ctx.backTo?.(); if (ctx.me && ctx.me()) {}'), ['openFile']);
});
