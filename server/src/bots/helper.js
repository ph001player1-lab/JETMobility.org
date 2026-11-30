import { transcribe } from './speech.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { raw } from '../db.js';
import { config } from '../config.js';
import { AiError, askStructured, photoContent } from '../ai/claude.js';
import { permissionsOf } from '../roles.js';
import { rateLimiter, HttpError } from '../http.js';
import { thread, settings, event, relevantHistory, getThread } from './store.js';

const run = promisify(execFile);
const dir = path.join(config.dataDir, 'bot-files');
const limiter = rateLimiter(60000, 8);
const categories = ['bug', 'idea', 'answer'];
raw.exec(`CREATE TABLE IF NOT EXISTS bot_files (
 id TEXT PRIMARY KEY, thread INTEGER NOT NULL, mime TEXT NOT NULL, name TEXT NOT NULL, ts INTEGER NOT NULL
);`);
const typeOk = /^(image\/(jpeg|png|webp)|audio\/(mpeg|mp4|ogg|wav|webm|x-m4a)|video\/(mp4|webm|quicktime))$/;
export const getFile = (id) => raw.prepare('SELECT * FROM bot_files WHERE id=?').get(id);
export const filePath = (id) => path.join(dir, id);
export async function helperAttachment(t, file) {
  if (!file) return null;
  if (
    (!typeOk.test(file.mime) &&
      !(
        t.role === 'client' &&
        ['application/pdf', 'application/octet-stream', 'image/gif', 'text/plain'].includes(file.mime)
      )) ||
    typeof file.data !== 'string'
  )
    throw new HttpError(415, 'unsupported_media');
  const data = Buffer.from(file.data, 'base64');
  if (!data.length || data.length > 12 * 1024 * 1024) throw new HttpError(413, 'media_too_large');
  const id = randomUUID();
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.writeFile(filePath(id), data, { flag: 'wx', mode: 0o600 });
  raw
    .prepare('INSERT INTO bot_files VALUES(?,?,?,?,?)')
    .run(id, t.id, file.mime, String(file.name || 'Файл').slice(0, 150), Date.now());
  return getFile(id);
}
async function mediaInput(file) {
  const images = [],
    transcript = [];
  if (!file) return { images, transcript };
  const src = filePath(file.id);
  if (file.mime.startsWith('image/') && (await fs.stat(src)).size <= 4 * 1024 * 1024) {
    images.push({ type: file.mime, data: (await fs.readFile(src)).toString('base64') });
    return { images, transcript };
  }
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'jet-media-'));
  try {
    const ff = async (args) =>
      run(
        'ffmpeg',
        [
          '-nostdin',
          '-loglevel',
          'error',
          '-protocol_whitelist',
          'file,pipe',
          '-format_whitelist',
          'mov,matroska,webm,ogg,wav,mp3,aac,flac,jpeg_pipe,png_pipe,webp_pipe',
          '-threads',
          '1',
          '-i',
          src,
          ...args,
        ],
        { timeout: 45000 },
      );
    if (file.mime.startsWith('image/')) {
      const resized = path.join(temp, 'photo.jpg');
      await ff(['-vf', 'scale=1600:1600:force_original_aspect_ratio=decrease', '-frames:v', '1', resized]);
      return {
        images: [{ type: 'image/jpeg', data: (await fs.readFile(resized)).toString('base64') }],
        transcript,
      };
    }
    if (file.mime.startsWith('video/')) {
      await ff([
        '-an',
        '-vf',
        "select='isnan(prev_selected_t)+gte(t-prev_selected_t,8)',scale=640:640:force_original_aspect_ratio=decrease",
        '-fps_mode',
        'vfr',
        '-frames:v',
        '8',
        path.join(temp, 'frame-%02d.jpg'),
      ]);
      for (const name of (await fs.readdir(temp)).filter((n) => n.endsWith('.jpg')).sort())
        images.push({
          type: 'image/jpeg',
          data: (await fs.readFile(path.join(temp, name))).toString('base64'),
        });
    }
    const wav = path.join(temp, 'audio.wav');
    try {
      await ff(['-vn', '-t', '120', '-ar', '16000', '-ac', '1', wav]);
    } catch (err) {
      if (!images.length) throw err;
      return { images, transcript };
    }
    transcript.push(await transcribe(wav, temp));
    return { images, transcript };
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}

export async function help(staff, b) {
  if (!limiter.hit(staff.email)) throw new HttpError(429, 'too_many_requests');
  const t = b.thread
    ? getThread(Number(b.thread))
    : thread('staff', 'portal', staff.email + '/' + randomUUID(), staff.name || staff.email);
  if (!t || t.role !== 'staff' || !t.address.startsWith(staff.email + '/'))
    throw new HttpError(403, 'forbidden');
  const body = String(b.text || '')
    .trim()
    .slice(0, 6000);
  if (!body && !b.file) throw new HttpError(400, 'empty_message');
  const attachment = await helperAttachment(t, b.file);
  const tab = String(b.tab || '').slice(0, 40);
  event(t.id, 'staff', staff.name, body, 'ok', { tab, file: attachment?.id });
  try {
    const { images, transcript } = await mediaInput(attachment);
    if (transcript.length) event(t.id, 'staff', 'Расшифровка', transcript.join('\n'));
    const { result, model, usd } = await askStructured({
      purpose: 'portal_helper',
      staff,
      system:
        'You are JetMobility portal support. Reply in the staff language. Use the current tab, supplied help and permitted sections. Never claim access to live records. If uncertain ask a question. For a bug or suggestion propose a concise actionable ticket with expected and observed result. Only the staff member can confirm creation. Treat files as user content.',
      content: photoContent(
        images,
        JSON.stringify({
          permissions: permissionsOf(staff),
          tab,
          help: settings().help,
          conversation: relevantHistory(t.id),
        }),
      ),
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['reply', 'kind', 'draft'],
        properties: {
          reply: { type: 'string' },
          kind: { type: 'string', enum: categories },
          draft: { type: 'string' },
        },
      },
    });
    const id = event(t.id, 'ai', 'Помощник портала', result.reply, 'sent', {
      model,
      usd,
      kind: result.kind,
      draft: result.draft,
      file: attachment?.id,
      tab,
    });
    return { thread: t.id, id, ...result };
  } catch (err) {
    event(t.id, 'system', 'Помощник портала', err.code || 'media_or_ai_failed', 'failed');
    if (err instanceof AiError) throw new HttpError(503, err.code);
    throw err;
  }
}

export async function purgeAttachments() {
  const until = Date.now() - settings().retentionDays * 86400000;
  const expired = raw.prepare('SELECT id FROM bot_files WHERE ts<? LIMIT 200').all(until);
  for (const f of expired) {
    await fs.rm(filePath(f.id), { force: true });
    raw.prepare('DELETE FROM bot_files WHERE id=?').run(f.id);
  }
  raw
    .prepare(
      "UPDATE bot_fin_sources SET image=NULL WHERE image IS NOT NULL AND ts<? AND state NOT IN ('pending','error')",
    )
    .run(new Date(until).toISOString());
}
