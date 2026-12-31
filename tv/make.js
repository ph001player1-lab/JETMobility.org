/**
 * Ролик, музыка и фото для телевизора в офисе (/tv). Запускается вместе с сервером, один раз всё готовит и выходит.
 *
 * Что делает: скачивает ролики и песни из media.json (бесплатные, лицензия проверена), сверяет каждый файл по
 * контрольной сумме и собирает:
 *   video-<версия>.mp4         — ролик без звука минут на пять: конец плавно переходит в начало;
 *   music-<стиль>-<версия>.mp3 — песни одного стиля подряд, громкость выровнена;
 *   photo-<версия>-NN.jpg      — кадры, если телевизор видео не потянул;
 *   list.json                  — что готово; его читает server/src/tvMedia.js.
 * Телевизор скачивает нужное один раз и крутит из своей памяти, поэтому файлы небольшие.
 * Повторный запуск с тем же списком сразу выходит. Не скачалось одно — остальное всё равно соберётся.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Меняем, когда поменялась сама сборка: файлы соберутся заново */
const RECIPE = 1;
const FADE = 0.8;
const FPS = 24;
const SEA_SEC = 120;

export const versionOf = (media) => crypto.createHash('sha1').update(JSON.stringify([RECIPE, media])).digest('hex').slice(0, 8);

/** Сколько секунд клип занимает в ролике: slow — во сколько раз замедлен */
export const lengthOf = (clip) => clip.sec * (clip.slow || 1);
/** Клипы идут по кругу внахлёст, поэтому каждый короче на один переход */
export const loopSeconds = (clips) => clips.reduce((sum, c) => sum + lengthOf(c) - FADE, 0);

/** Кадр 1280×720 из любого клипа: вертикальный обрезаем посередине (cut — где резать, 0 — верх, 1 — низ) */
function frame(clip) {
  return [
    `setpts=${clip.slow || 1}*(PTS-STARTPTS)`, ...(clip.slow > 1 ? [`framerate=fps=${FPS}`] : []), `fps=${FPS}`, 'scale=1280:720:force_original_aspect_ratio=increase:flags=lanczos',
    `crop=1280:720:(iw-1280)/2:(ih-720)*${clip.cut ?? 0.5}`, 'setsar=1', 'format=yuv420p'
  ].join(',');
}

/** Кусок ролика: клип без начала (оно ушло в прошлый переход), в конце плавно сменяется следующим */
export function pieceArgs(clip, next, files, out) {
  const len = lengthOf(clip);
  return [
    '-ss', String(clip.from || 0), '-t', String(clip.sec), '-i', files[0],
    '-ss', String(next.from || 0), '-t', String(FADE / (next.slow || 1) + 0.2), '-i', files[1],
    '-filter_complex', `[0:v]${frame(clip)},trim=start=${FADE}:end=${len},setpts=PTS-STARTPTS[a];[1:v]${frame(next)},trim=end=${FADE},setpts=PTS-STARTPTS[b];`
      + `[a][b]xfade=transition=fade:duration=${FADE}:offset=${(len - 2 * FADE).toFixed(3)},format=yuv420p[v]`,
    '-map', '[v]', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-profile:v', 'high', '-level', '4.0', '-crf', '23', '-maxrate', '2000k', '-bufsize', '4000k',
    '-g', String(FPS * 2), '-keyint_min', String(FPS), '-r', String(FPS), '-video_track_timescale', '12288', out
  ];
}

/** Одна песня: громкость одна на всех, в конце — короткое затухание. По одной, а не все сразу: иначе — 600 МБ памяти */
export function songArgs(sec, file, out) {
  return ['-i', file, '-map', '0:a:0', '-map_metadata', '-1', '-af', `loudnorm=I=-16:TP=-1.5:LRA=11,aresample=44100,aformat=sample_fmts=s16:channel_layouts=stereo,afade=t=in:d=0.3,afade=t=out:st=${Math.max(0, sec - 2.5)}:d=2.5`,
    '-c:a', 'flac', '-compression_level', '1', out];
}

/** Шум моря: две волны разной длины, обе укладываются в круг целое число раз — стыка не слышно */
export function seaArgs(out) {
  const side = (seed) => `anoisesrc=color=pink:sample_rate=44100:amplitude=0.6:duration=${SEA_SEC}:seed=${seed}`;
  const swell = "volume='0.22+0.5*pow(0.5+0.5*sin(2*PI*t/12),2)+0.25*pow(0.5+0.5*sin(2*PI*t/20+1),3)':eval=frame";
  return ['-f', 'lavfi', '-i', side(7), '-f', 'lavfi', '-i', side(11), '-filter_complex', `[0:a][1:a]join=inputs=2:channel_layout=stereo,lowpass=f=1400,highpass=f=60,${swell},volume=1.6[a]`,
    '-map', '[a]', '-c:a', 'libmp3lame', '-b:a', '96k', out];
}

/** Какая песня с какой секунды: подпись автора на экране — условие лицензии */
export function timeline(tracks) {
  let at = 0;
  return tracks.map((t) => { const row = { at: Math.round(at), title: t.title }; at += t.sec; return row; });
}

/* ------------------------------------------------------------ Работа с файлами */

const say = (text) => console.log(`TV media: ${text}`);

/** Низкий приоритет и один поток: сайт и бот важнее */
function run(bin, args) {
  return new Promise((resolve, reject) => {
    const child = spawn('nice', ['-n', '19', bin, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`${bin} ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`))));
  });
}
const ffmpeg = (args) => run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-threads', '1', '-filter_threads', '1', ...args]);
const seconds = async (file) => Number(await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]));

const shaOf = (file) => new Promise((resolve, reject) => {
  const h = crypto.createHash('sha256');
  fs.createReadStream(file).on('data', (d) => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
});

/** Скачать и сверить: подменённый или недокачанный файл на телевизор не попадёт */
export async function download(item, dir, { tries = 3, pause = 5000, fetcher = fetch } = {}) {
  const file = path.join(dir, `${item.sha256.slice(0, 24)}${path.extname(new URL(item.url).pathname)}`);
  if (fs.existsSync(file) && await shaOf(file) === item.sha256) return file;
  for (let i = 1; ; i++) {
    try {
      const r = await fetcher(item.url, { signal: AbortSignal.timeout(10 * 60000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const part = `${file}.part`;
      fs.writeFileSync(part, '');
      for await (const chunk of r.body) fs.appendFileSync(part, chunk);
      if (await shaOf(part) !== item.sha256) throw new Error('checksum differs');
      fs.renameSync(part, file);
      return file;
    } catch (err) {
      if (i >= tries) { say(`${item.title || item.url} skipped: ${err.message}`); return null; }
      await new Promise((done) => setTimeout(done, pause * i));
    }
  }
}

const readList = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'list.json'), 'utf8')); } catch { return null; } };
/** Список меняется целиком: сервер никогда не прочитает половину */
function saveList(dir, list) {
  fs.writeFileSync(path.join(dir, 'list.json.new'), JSON.stringify(list));
  fs.renameSync(path.join(dir, 'list.json.new'), path.join(dir, 'list.json'));
}
export const filesOf = (list) => [list?.video, ...(list?.music || [])].filter(Boolean).map((x) => x.file).concat(list?.photos || []);

async function makeVideo(media, dir, tmp, v) {
  const clips = [];
  for (const c of media.video) { const file = await download(c, tmp); if (file) clips.push({ ...c, file }); }
  if (clips.length < 2) return null;
  const pieces = [];
  for (const [i, c] of clips.entries()) {
    const next = clips[(i + 1) % clips.length];
    const out = path.join(tmp, `piece-${v}-${i}.mp4`);
    await ffmpeg(pieceArgs(c, next, [c.file, next.file], out));
    pieces.push(out);
  }
  const names = path.join(tmp, 'pieces.txt');
  fs.writeFileSync(names, pieces.map((p) => `file '${p}'\n`).join(''));
  const file = `video-${v}.mp4`;
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', names, '-c', 'copy', '-movflags', '+faststart', path.join(tmp, file)]);
  fs.renameSync(path.join(tmp, file), path.join(dir, file));
  const photos = [];
  for (const [i, p] of pieces.entries()) {
    const photo = `photo-${v}-${String(i + 1).padStart(2, '0')}.jpg`;
    await ffmpeg(['-ss', String((await seconds(p)) / 3), '-i', p, '-frames:v', '1', '-q:v', '4', path.join(dir, photo)]);
    photos.push(photo);
  }
  return { video: { file, size: fs.statSync(path.join(dir, file)).size, sec: Math.round(await seconds(path.join(dir, file))) }, photos };
}

async function makeMusic(style, dir, tmp, v) {
  const file = `music-${style.key}-${v}.mp3`;
  const tracks = [];
  if (style.tracks) {
    for (const t of style.tracks) { const f = await download(t, tmp); if (f) tracks.push({ ...t, file: f, sec: await seconds(f) }); }
    if (!tracks.length) return null;
    const songs = [];
    for (const [i, t] of tracks.entries()) {
      const out = path.join(tmp, `song-${style.key}-${v}-${i}.flac`);
      await ffmpeg(songArgs(t.sec, t.file, out));
      songs.push(out);
    }
    const names = path.join(tmp, `${style.key}.txt`);
    fs.writeFileSync(names, songs.map((f) => `file '${f}'\n`).join(''));
    await ffmpeg(['-f', 'concat', '-safe', '0', '-i', names, '-map', '0:a', '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', '128k', path.join(tmp, file)]);
    for (const f of songs) fs.rmSync(f, { force: true });
  } else await ffmpeg(seaArgs(path.join(tmp, file)));
  fs.renameSync(path.join(tmp, file), path.join(dir, file));
  return { key: style.key, file, size: fs.statSync(path.join(dir, file)).size, sec: Math.round(await seconds(path.join(dir, file))), tracks: timeline(tracks) };
}

export async function make(media, dir) {
  const v = versionOf(media);
  const old = readList(dir);
  const complete = (list) => list?.v === v && list.done && filesOf(list).every((f) => fs.existsSync(path.join(dir, f)));
  if (complete(old)) { say(`ready (${v})`); return true; }
  const tmp = path.join(dir, 'work');
  fs.mkdirSync(tmp, { recursive: true });
  const started = Date.now();
  say(`preparing ${v}: ${media.video.length} clips, ${media.music.length} music styles`);
  const list = { v, done: false, video: null, photos: [], music: [] };
  // Пока новое готовится, телевизор показывает прежнее; список меняем, когда готов сам ролик
  let whole = true;
  const picture = await makeVideo(media, dir, tmp, v).catch((err) => { say(`video failed: ${err.message}`); return null; });
  if (picture) Object.assign(list, picture); else whole = false;
  if (picture || !old) saveList(dir, list);
  for (const style of media.music) {
    const got = await makeMusic(style, dir, tmp, v).catch((err) => { say(`${style.key} failed: ${err.message}`); return null; });
    if (!got) { whole = false; continue; }
    list.music.push(got);
    if (picture || !old) saveList(dir, list);
  }
  if (!whole) { say('not everything is ready, will try again'); return false; }
  saveList(dir, { ...list, done: true });
  // Исходники и прежняя сборка больше не нужны — место на диске не копим
  const keep = new Set([...filesOf(list), 'list.json']);
  for (const f of fs.readdirSync(dir)) if (/^(video|music|photo)-/.test(f) && !keep.has(f)) fs.rmSync(path.join(dir, f), { force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  say(`done in ${Math.round((Date.now() - started) / 60000)} min, ${Math.round(filesOf(list).reduce((s, f) => s + fs.statSync(path.join(dir, f)).size, 0) / 1e6)} MB`);
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const media = JSON.parse(fs.readFileSync(new URL('./media.json', import.meta.url), 'utf8'));
  make(media, process.env.MEDIA_DIR || '/media')
    .then((ok) => { process.exitCode = ok ? 0 : 1; })
    .catch((err) => { console.error('TV media failed:', err); process.exitCode = 1; });
}
