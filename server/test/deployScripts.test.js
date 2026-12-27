// 🔒 Выкатка и восстановление (решение владельца 27.12): копия базы перед заменой версии, прежняя версия
// возвращается сама, база из копии встаёт на место, а прежняя не пропадает. Скрипты настоящие, Docker и GitHub —
// подставные. Данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { migrate } from '../src/migrations.js';
import { saveCopy, keepCopy, listCopies, checkCopy, restoreCopy, undoRestore } from '../src/dbCopy.js';
import { zipBuffer } from '../src/zip.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kokon-deploy-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const repo = fileURLToPath(new URL('../..', import.meta.url));
const GIT = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@test.dev', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@test.dev' };
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { env: { ...process.env, ...GIT }, encoding: 'utf8' }).trim();

// Подставной Docker: помнит, какая версия «работает»; команды dbCopy.js выполняет по-настоящему
const DOCKER = `#!/usr/bin/env bash
S="$KOKON_HOME/state"
echo "docker $*" >> "$S/calls"
if [[ "$1" == image ]]; then echo "$3 $4" >> "$S/tags"; exit 0; fi
shift 3; cmd="$1"; shift
case "$cmd" in
  exec)
    [[ "$*" == *"caddy reload"* ]] && exit 0
    v="$(cat "$S/running" 2>/dev/null)"; [[ -n "$v" ]] || exit 1
    grep -qx "$v" "$S/broken" 2>/dev/null && exit 1
    [[ "$*" == *printenv* ]] && { echo "$v"; exit 0; }
    [[ -f "$S/bad-base" && "$(cat "$S/bad-base")" == "$(node -p "require('fs').statSync('$DATA_DIR/kokon.db').size")" ]] && exit 1
    echo "{\\"status\\":\\"ok\\",\\"version\\":\\"$v\\"}" ;;
  up) echo "$APP_VERSION" > "$S/running" ;;
  stop) rm -f "$S/running" ;;
  run)
    host=""; while [[ "$1" == -* ]]; do [[ "$1" == -v ]] && { host="\${2%%:*}"; shift; }; shift; done
    shift
    [[ "$*" == *selfcheck.js* ]] && exit "$(cat "$S/selfcheck" 2>/dev/null || echo 0)"
    args=(); for a in "$@"; do args+=("\${a/#\\/restore/$host}"); done
    cd "$SERVER_DIR" && exec "\${args[@]}" ;;
esac
exit 0
`;
const CURL = '#!/usr/bin/env bash\necho \'{"total_count": 1, "check_runs": [{"status": "completed", "conclusion": "success"}]}\'\n';

function base(file, plate, { rows = 1 } = {}) {
  const d = new DatabaseSync(file);
  const log = console.log;
  console.log = () => {};
  try { migrate(d); } finally { console.log = log; }
  d.exec('PRAGMA journal_mode = WAL');
  for (let i = 0; i < rows; i++) d.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(`mark${i || ''}`, plate);
  d.close();
}
const mark = (file) => { const d = new DatabaseSync(file, { readOnly: true }); try { return d.prepare("SELECT value FROM settings WHERE key = 'mark'").get().value; } finally { d.close(); } };

function server(name) {
  const home = path.join(root, name);
  const origin = path.join(home, 'origin');
  fs.mkdirSync(path.join(home, 'state'), { recursive: true });
  fs.mkdirSync(path.join(home, 'bin'));
  fs.mkdirSync(path.join(home, 'data'));
  fs.mkdirSync(path.join(origin, 'deploy'), { recursive: true });
  for (const f of ['update.sh', 'restore.sh']) fs.copyFileSync(path.join(repo, 'deploy', f), path.join(origin, 'deploy', f));
  fs.writeFileSync(path.join(origin, 'code'), 'one');
  git(origin, 'init', '-q', '-b', 'main');
  git(origin, 'add', '.');
  git(origin, 'commit', '-qm', 'one');
  execFileSync('git', ['clone', '-q', origin, path.join(home, 'app')], { env: { ...process.env, ...GIT } });
  for (const [f, text] of [['docker', DOCKER], ['curl', CURL], ['vnstat', '#!/bin/sh\n']]) fs.writeFileSync(path.join(home, 'bin', f), text, { mode: 0o755 });
  fs.writeFileSync(path.join(home, '.env'), 'INTERNAL_SECRET=s\nDIAG_TOKEN=d\n');
  base(path.join(home, 'data', 'kokon.db'), 'live');
  const env = { PATH: `${path.join(home, 'bin')}:${process.env.PATH}`, HOME: home, KOKON_HOME: home, KOKON_WAIT: '0', DATA_DIR: path.join(home, 'data'), UPLOADS_DIR: path.join(home, 'uploads'), SERVER_DIR: path.join(repo, 'server'), ...GIT };
  const state = (f) => { try { return fs.readFileSync(path.join(home, 'state', f), 'utf8').trim(); } catch { return ''; } };
  const run = (script, args = [], input = '') => {
    const r = spawnSync('bash', [path.join(home, 'app', 'deploy', script), ...args], { env, input, encoding: 'utf8' });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const commit = (text) => { fs.writeFileSync(path.join(origin, 'code'), text); git(origin, 'commit', '-qam', text); return git(origin, 'rev-parse', '--short', 'HEAD'); };
  const set = (f, text) => fs.writeFileSync(path.join(home, 'state', f), text);
  const head = () => git(path.join(home, 'app'), 'rev-parse', '--short', 'HEAD');
  set('running', head());
  return { home, state, set, run, commit, head, data: path.join(home, 'data') };
}

test('обычная выкатка: копия базы сделана до замены версии, старых копий не больше пяти', () => {
  const s = server('ok');
  for (let i = 1; i <= 6; i++) {
    fs.mkdirSync(path.join(s.data, 'backups'), { recursive: true });
    fs.writeFileSync(path.join(s.data, 'backups', `deploy-2026-12-0${i}-100000.db.gz`), 'x');
  }
  const next = s.commit('two');
  const r = s.run('update.sh');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Копия базы перед выкаткой: deploy-/);
  assert.match(r.out, new RegExp(`работает версия ${next}`));
  const calls = s.state('calls').split('\n');
  const at = (re) => calls.findIndex((c) => re.test(c));
  assert.ok(at(/dbCopy\.js save/) > at(/selfcheck/) && at(/dbCopy\.js save/) < at(/ up -d/), 'после самопроверки, до запуска');
  const copies = listCopies(s.data);
  assert.equal(copies.length, 5);
  assert.equal(checkCopy(path.join(s.data, 'backups', copies[0].name)).lines.length, 2);
});

test('новая версия не запустилась: прежняя возвращается сама — код, образы, версия', () => {
  const s = server('broken');
  const old = s.head();
  const next = s.commit('two');
  s.set('broken', `${next}\n`);
  const r = s.run('update.sh');
  assert.equal(r.code, 1);
  assert.match(r.out, new RegExp(`Версия ${next} не запустилась — вернул прежнюю ${old}, портал работает`));
  assert.match(r.out, /Копия базы до выкатки: deploy-/);
  assert.equal(s.head(), old);
  assert.equal(s.state('running'), old);
  const tags = s.state('tags').split('\n');
  for (const name of ['kokon-bot', 'kokon-observer', 'kokon-wabot']) {
    assert.ok(tags.indexOf(`${name}:latest ${name}:previous`) < tags.lastIndexOf(`${name}:previous ${name}:latest`), name);
  }
  assert.equal(mark(path.join(s.data, 'kokon.db')), 'live', 'база не тронута');
});

test('прежняя тоже не отвечает: честно говорим и называем копию базы', () => {
  const s = server('both');
  const old = s.head();
  const next = s.commit('two');
  const real = fs.readFileSync(path.join(s.home, 'bin', 'docker'), 'utf8');
  // Прежняя версия «ломается» в момент возврата
  fs.writeFileSync(path.join(s.home, 'bin', 'docker'), real.replace('  up) ', `  up) [[ "$APP_VERSION" == ${old} ]] && echo ${old} >> "$S/broken"; `));
  s.set('broken', `${next}\n`);
  const r = s.run('update.sh');
  assert.equal(r.code, 1);
  assert.match(r.out, /Прежняя версия тоже не отвечает/);
  assert.match(r.out, /restore\.sh deploy-/);
});

test('самопроверка красная: работающая версия не тронута, копия базы не нужна', () => {
  const s = server('red');
  const old = s.head();
  s.commit('two');
  s.set('selfcheck', '10');
  const r = s.run('update.sh');
  assert.equal(r.code, 1);
  assert.match(r.out, /Не поставлено/);
  assert.equal(s.head(), old);
  assert.equal(s.state('running'), old);
  assert.doesNotMatch(s.state('calls'), /dbCopy|compose .* up -d/);
});

test('restore.sh: список, отказ без «да», база и фото из архива, прежняя база рядом', async () => {
  const s = server('restore');
  const from = path.join(root, 'из Telegram.zip');
  const other = path.join(root, 'other.db');
  base(other, 'copy');
  fs.writeFileSync(from, await zipBuffer([
    { name: 'kokon-db-2026-12-27-0300.db.gz', data: (await import('node:zlib')).gzipSync(fs.readFileSync(other)) },
    { name: 'site-photos/models/a.webp', data: Buffer.from('фото') },
    { name: 'site-photos/../../evil', data: Buffer.from('x') }
  ]));
  assert.match(s.run('restore.sh').out, /Копий на сервере пока нет/);

  const no = s.run('restore.sh', [from], 'нет\n');
  assert.equal(no.code, 0, no.out);
  assert.match(no.out, /фото для сайта: 1/);
  assert.match(no.out, /Ничего не менял/);
  assert.doesNotMatch(s.state('calls'), / stop bot/);

  const r = s.run('restore.sh', [from], 'да\n');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /портал работает на базе из копии/);
  assert.equal(mark(path.join(s.data, 'kokon.db')), 'copy');
  assert.equal(fs.readFileSync(path.join(s.home, 'uploads', 'models', 'a.webp'), 'utf8'), 'фото');
  assert.equal(fs.existsSync(path.join(s.home, 'evil')), false);
  const [kept] = listCopies(s.data);
  assert.equal(kept.kind, 'before-restore');
  assert.equal(mark(path.join(s.data, 'backups', kept.name)), 'live');

  // Прежнюю можно вернуть тем же способом — по имени из списка
  const back = s.run('restore.sh', [kept.name, '--yes']);
  assert.equal(back.code, 0, back.out);
  assert.equal(mark(path.join(s.data, 'kokon.db')), 'live');
});

test('restore.sh: чужой файл не ставится; с копией портал не поднялся — прежняя база возвращается', () => {
  const s = server('undo');
  const bad = path.join(root, 'bad.db.gz');
  fs.writeFileSync(bad, 'это не база');
  const no = s.run('restore.sh', [bad, '--yes']);
  assert.equal(no.code, 1);
  assert.match(no.out, /Портал не тронут/);
  assert.doesNotMatch(s.state('calls'), / stop bot/);

  const big = path.join(root, 'big.db');
  base(big, 'copy', { rows: 3000 });
  s.set('bad-base', String(fs.statSync(big).size));
  const r = s.run('restore.sh', [big, '--yes']);
  assert.equal(r.code, 1);
  assert.match(r.out, /Вернул прежнюю базу, портал работает/);
  assert.equal(mark(path.join(s.data, 'kokon.db')), 'live');
});

test('база занята работающим сервером — не трогаем; ночных копий не больше семи', async () => {
  const dir = path.join(root, 'busy');
  fs.mkdirSync(dir);
  const live = path.join(dir, 'kokon.db');
  base(live, 'live');
  const name = await saveCopy(dir, Date.parse('2026-12-27T03:00:00+07:00'));
  assert.equal(name, 'deploy-2026-12-27-030000.db.gz');
  const open = new DatabaseSync(live);
  open.exec('BEGIN IMMEDIATE');
  assert.throws(() => restoreCopy(dir, dir, path.join(dir, 'backups', name)), /База занята/);
  open.exec('ROLLBACK');
  open.close();
  assert.equal(mark(live), 'live');
  assert.equal(fs.existsSync(`${live}.new`), false);
  for (let i = 0; i < 9; i++) await keepCopy(dir, 'night', Buffer.from('x'), Date.parse('2026-12-01T03:00:00+07:00') + i * 86400000);
  const night = listCopies(dir).filter((c) => c.kind === 'night');
  assert.deepEqual([night.length, night[0].name], [7, 'night-2026-12-09-030000.db.gz']);
  assert.equal(undoRestore(dir), null);
});
